#!/usr/bin/env python3
"""Локальное окно запуска Telegram-бота."""

import json
import os
from pathlib import Path
from queue import Empty, SimpleQueue
import re
import shutil
import signal
import subprocess
from tempfile import NamedTemporaryFile
from threading import Thread
from time import monotonic
import tkinter as tk
from tkinter import messagebox, ttk
import webbrowser

ROOT = Path(__file__).resolve().parent
FIELDS = {
    "TELEGRAM_BOT_TOKEN": "Токен от @BotFather",
    "TELEGRAM_ADMIN_IDS": "Telegram ID команды",
    "TELEGRAM_WEB_APP_URL": "Адрес Mini App",
    "TELEGRAM_API_PORT": "Локальный порт API",
    "TELEGRAM_MOD_CHAT_ID": "ID группы для модерации",
    "TELEGRAM_PUBLIC_API_IP": "Публичный IPv4 API",
}
TOKEN_KEY = "TELEGRAM_BOT_TOKEN"
PARSE_ENV = """const { readFileSync } = require("node:fs");
const { parseEnv } = require("node:util");
process.stdout.write(JSON.stringify(parseEnv(readFileSync(0, "utf8"))));"""
VALIDATE_CONFIG = """try {
  require("./bot/bot.cjs").readConfig(process.env);
} catch (error) {
  process.stderr.write(error.message);
  process.exitCode = 1;
}"""
READY = re.compile(r"^Лис запущен\. Открой @([A-Za-z0-9_]+) в Telegram")
ALREADY_RUNNING = "Лис уже запущен."


def parse_env(node, source):
    result = subprocess.run(
        [node, "-e", PARSE_ENV], input=source, capture_output=True,
        encoding="utf-8", timeout=5,
    )
    if result.returncode:
        raise ValueError("Для чтения настроек нужен Node.js 22.13 или новее.")
    return json.loads(result.stdout)


def quote_env(value):
    if "\n" in value or "\r" in value or "\0" in value:
        raise ValueError("В настройках окна можно использовать только однострочные значения.")
    for quote in ("'", '"', "`"):
        if quote not in value:
            return f"{quote}{value}{quote}"
    raise ValueError("В одном из полей слишком много разных кавычек.")


def save_settings(root, node, values):
    path = root / ".env"
    previous = path.read_text(encoding="utf-8") if path.exists() else ""
    known = parse_env(node, previous)
    source = previous if path.exists() else (root / ".env.example").read_text(encoding="utf-8")
    for name, value in values.items():
        if known.get(name) == value:
            continue
        assignment = f"{name}={quote_env(value)}"
        pattern = rf"(?m)^[ \t]*(?:export[ \t]+)?{name}[ \t]*=[^\n]*"
        source, count = re.subn(pattern, lambda _: assignment, source)
        if not count:
            source = f"{source.rstrip()}\n{assignment}\n"
    parsed = parse_env(node, source)
    if parsed != (known | values) and path.exists():
        raise ValueError("В .env есть нестандартные записи. Измени параметры вручную, чтобы сохранить остальные настройки.")
    if any(parsed.get(key) != value for key, value in values.items()):
        raise ValueError("Проверь значения полей. Их не удалось записать в .env.")

    environment = dict(os.environ)
    environment.update({key: value for key, value in parsed.items() if key not in environment})
    environment.update(values)
    validation = subprocess.run(
        [node, "-e", VALIDATE_CONFIG], cwd=root, env=environment, capture_output=True,
        encoding="utf-8", timeout=5,
    )
    if validation.returncode:
        raise ValueError(validation.stderr.strip() or "Не удалось проверить настройки бота.")

    if source != previous:
        temporary = None
        try:
            with NamedTemporaryFile(mode="w", encoding="utf-8", dir=root, prefix=".env.tmp-", delete=False) as file:
                temporary = Path(file.name)
                file.write(source)
            os.replace(temporary, path)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
    return {**os.environ, **values}


def restart_active_service(root):
    systemctl = shutil.which("systemctl")
    if systemctl is None:
        return False
    service = [systemctl, "--user"]
    unit = "fox-guide.service"
    result = subprocess.run(
        [*service, "show", unit, "-p", "ActiveState", "-p", "WorkingDirectory"],
        capture_output=True, encoding="utf-8", timeout=3,
    )
    properties = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
    if (result.returncode or properties.get("ActiveState") not in {"active", "activating"}
            or properties.get("WorkingDirectory") != str(root)):
        return False
    result = subprocess.run(
        [*service, "--no-block", "restart", unit], capture_output=True, encoding="utf-8", timeout=3,
    )
    if result.returncode:
        raise ValueError(result.stderr.strip() or "Не удалось перезапустить службу Лиса.")
    return True


class Launcher:
    def __init__(self, window, root=ROOT):
        self.window = window
        self.root = root
        self.node = shutil.which("node")
        self.process = None
        self.messages = SimpleQueue()
        self.stop_at = None
        self.stopping = False
        self.restarting = False
        self.already_running = False
        self.closing = False
        self.username = None
        self.values = {}
        self.inputs = []

        self.window.title("Лис-проводник")
        self.window.geometry("690x645")
        self.window.minsize(585, 580)

        content = ttk.Frame(window, padding=18)
        content.pack(fill="both", expand=True)
        content.columnconfigure(1, weight=1)
        hint_row = len(FIELDS) + 2
        content.rowconfigure(hint_row + 2, weight=1)

        ttk.Label(content, text="Лис-проводник", font=("TkDefaultFont", 20, "bold")).grid(
            row=0, column=0, columnspan=2, sticky="w"
        )
        self.status = tk.StringVar(value="Остановлен")
        ttk.Label(content, textvariable=self.status).grid(row=1, column=0, columnspan=2, sticky="w", pady=(1, 12))

        for row, (name, label) in enumerate(FIELDS.items(), start=2):
            ttk.Label(content, text=label).grid(row=row, column=0, sticky="w", padx=(0, 12), pady=4)
            value = tk.StringVar()
            self.values[name] = value
            field = ttk.Entry(content, textvariable=value, show="•" if name == TOKEN_KEY else "")
            field.grid(row=row, column=1, sticky="ew", pady=4)
            self.inputs.append(field)
        ttk.Label(
            content, text="Для старта нужен токен. /id покажет ID команды, /chatid — ID группы.",
            wraplength=545,
        ).grid(row=hint_row, column=0, columnspan=2, sticky="w", pady=(6, 10))

        actions = ttk.Frame(content)
        actions.grid(row=hint_row + 1, column=0, columnspan=2, sticky="ew", pady=(0, 12))
        self.start_button = ttk.Button(actions, text="Сохранить и запустить", command=self.start)
        self.start_button.pack(side="left")
        self.stop_button = ttk.Button(actions, text="Остановить", command=self.stop, state="disabled")
        self.stop_button.pack(side="left", padx=8)
        self.restart_button = ttk.Button(actions, text="Перезапустить", command=self.restart, state="disabled")
        self.restart_button.pack(side="left")
        self.telegram_button = ttk.Button(actions, text="Открыть бота", command=self.open_bot, state="disabled")
        self.telegram_button.pack(side="right")

        journal = ttk.LabelFrame(content, text="Журнал", padding=8)
        journal.grid(row=hint_row + 2, column=0, columnspan=2, sticky="nsew")
        scrollbar = ttk.Scrollbar(journal)
        scrollbar.pack(side="right", fill="y")
        self.log = tk.Text(journal, state="disabled", wrap="word", yscrollcommand=scrollbar.set, height=8,
                           background="#17233b", foreground="#eef3ff", borderwidth=0, padx=8, pady=6)
        self.log.pack(side="left", fill="both", expand=True)
        scrollbar.config(command=self.log.yview)

        window.protocol("WM_DELETE_WINDOW", self.close)
        self.load_settings()
        window.after(100, self.poll)

    def load_settings(self):
        path = self.root / ".env"
        settings = {}
        try:
            if self.node is None:
                raise ValueError("Установи Node.js 22.13 или новее, чтобы запустить бота.")
            if path.exists():
                settings = parse_env(self.node, path.read_text(encoding="utf-8"))
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            self.append_log(str(error))
        for name, field in self.values.items():
            field.set(settings.get(name, os.environ.get(name, "")))

    def append_log(self, text):
        self.log.configure(state="normal")
        self.log.insert("end", text.rstrip() + "\n")
        if int(self.log.index("end-1c").split(".")[0]) > 500:
            self.log.delete("1.0", "2.0")
        self.log.see("end")
        self.log.configure(state="disabled")

    def start(self):
        if self.process is not None:
            return
        values = {name: value.get().strip() for name, value in self.values.items()}
        try:
            if self.node is None:
                raise ValueError("Установи Node.js 22.13 или новее, чтобы запустить бота.")
            if not values[TOKEN_KEY]:
                raise ValueError("Вставь токен от @BotFather.")
            environment = save_settings(self.root, self.node, values)
            if restart_active_service(self.root):
                self.status.set("Запрошен перезапуск службы Лиса")
                self.append_log("Лис уже работает через systemd. Служба применит сохранённые настройки при перезапуске.")
                return
            self.process = subprocess.Popen(
                [self.node, "--env-file=.env", "bot/bot.cjs"],
                cwd=self.root, env=environment, stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                text=True, encoding="utf-8", errors="replace",
                start_new_session=os.name == "posix",
            )
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            messagebox.showerror("Лис не запустился", str(error), parent=self.window)
            return

        self.status.set("Запускается…")
        self.username = None
        self.already_running = False
        self.start_button.configure(state="disabled")
        self.stop_button.configure(state="normal")
        self.restart_button.configure(state="normal")
        self.telegram_button.configure(state="disabled")
        self.set_fields("disabled")
        self.append_log("Запускаю бота…")
        Thread(target=self.read_output, args=(self.process, values[TOKEN_KEY]), daemon=True).start()

    def set_fields(self, state):
        for entry in self.inputs:
            entry.configure(state=state)

    def read_output(self, process, token):
        with process.stdout as output:
            for line in output:
                self.messages.put(line.replace(token, "[токен скрыт]"))
        self.messages.put(process.wait())

    def poll(self):
        while True:
            try:
                message = self.messages.get_nowait()
            except Empty:
                break
            if isinstance(message, int):
                self.process_ended(message)
                if self.closing:
                    return
                break
            self.append_log(message)
            if message.startswith(ALREADY_RUNNING):
                self.already_running = True
            ready = READY.match(message)
            if ready and not self.stopping:
                self.username = ready[1]
                self.status.set(f"Запущен · @{self.username}")
                self.telegram_button.configure(state="normal")

        if self.process is not None and self.stop_at is not None and monotonic() >= self.stop_at:
            self.stop_at = None
            if self.process.poll() is None:
                self.append_log("Процесс долго не отвечает. Завершаю его.")
                try:
                    if os.name == "posix":
                        os.killpg(self.process.pid, signal.SIGKILL)
                    else:
                        self.process.kill()
                except ProcessLookupError:
                    pass
        self.window.after(100, self.poll)

    def process_ended(self, code):
        if self.already_running:
            self.status.set("Лис уже запущен в другом процессе")
        else:
            self.status.set("Остановлен" if self.stopping or not code else f"Ошибка процесса · код {code}")
            self.append_log("Бот остановлен." if self.stopping or not code else f"Процесс завершился с кодом {code}.")
        self.process = None
        self.stopping = False
        self.stop_at = None
        if self.closing:
            self.window.destroy()
            return
        self.start_button.configure(state="normal")
        self.stop_button.configure(state="disabled")
        self.restart_button.configure(state="disabled")
        self.telegram_button.configure(state="disabled")
        self.set_fields("normal")
        if self.restarting:
            self.restarting = False
            self.start()

    def restart(self):
        self.restarting = True
        self.stop()

    def stop(self):
        if self.process is None or self.stopping:
            return
        self.stopping = True
        self.status.set("Останавливается…")
        self.stop_button.configure(state="disabled")
        self.restart_button.configure(state="disabled")
        self.telegram_button.configure(state="disabled")
        self.stop_at = monotonic() + 6
        self.process.terminate()

    def close(self):
        if self.process is None:
            self.window.destroy()
        else:
            self.closing = True
            self.stop()

    def open_bot(self):
        if self.username:
            webbrowser.open(f"https://t.me/{self.username}")


if __name__ == "__main__":
    window = tk.Tk()
    Launcher(window)
    window.mainloop()
