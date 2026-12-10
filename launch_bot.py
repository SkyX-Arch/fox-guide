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
PAGES = {
    "Подключение": {
        "TELEGRAM_BOT_TOKEN": ("Токен от @BotFather", ""),
        "TELEGRAM_CONTACT": ("Контакт команды в Telegram", ""),
        "TELEGRAM_TIME_ZONE": ("Часовой пояс", "Asia/Yekaterinburg"),
        "TELEGRAM_WEB_APP_URL": ("Адрес Mini App", ""),
        "TELEGRAM_API_PORT": ("Локальный порт API", ""),
        "TELEGRAM_PUBLIC_API_IP": ("Публичный IPv4 API", ""),
        "TELEGRAM_ARTICLE_GIT_REMOTE": ("GitHub SSH · публикация статей", ""),
    },
    "Сообщество": {
        "TELEGRAM_MOD_CHAT_ID": ("ID группы · команда /chatid", ""),
        "TELEGRAM_ADMIN_CHANNEL": ("Канал для синхронизации", ""),
        "TELEGRAM_SYNC_CHAT_ADMINS": ("Включать админов группы в команду", "on"),
        "TELEGRAM_ADMIN_IDS": ("Постоянные ID команды · через запятую", ""),
        "TELEGRAM_RULES_URL": ("HTTPS-ссылка на правила", ""),
        "TELEGRAM_CHAT_URL": ("HTTPS-ссылка на чат", ""),
    },
    "Модерация": {
        "TELEGRAM_GATE_MODE": ("Допуск по правилам", "chat"),
        "TELEGRAM_DEFAULT_MUTE_MIN": ("Мут без указанного времени · мин", "60"),
        "TELEGRAM_WARN_THRESHOLD": ("Порог предупреждений · 0 без автомута", "0"),
        "TELEGRAM_WARN_MUTE_MIN": ("Автомут · мин", "60"),
        "TELEGRAM_REQUIRE_MOD_REASON": ("Требовать причину наказания", "off"),
    },
    "Опыт": {
        "TELEGRAM_MESSAGE_XP": ("Опыт за сообщение · 0 выключает", "2"),
        "TELEGRAM_XP_DAILY_MESSAGES": ("Лимит сообщений с опытом в день", "5"),
        "TELEGRAM_XP_COOLDOWN_SEC": ("Пауза между начислениями · сек", "120"),
        "TELEGRAM_XP_MANUAL_MAX": ("Максимум за одно /xp", "100"),
    },
}
OPTIONS = {
    "TELEGRAM_SYNC_CHAT_ADMINS": {"Включено": "on", "Выключено": "off"},
    "TELEGRAM_GATE_MODE": {"Настраивается командой /modrules": "chat", "Включён": "on", "Выключен": "off"},
    "TELEGRAM_REQUIRE_MOD_REASON": {"Да": "on", "Нет": "off"},
}
MENU_KEY = "TELEGRAM_COMMAND_MENU"
DISABLED_KEY = "TELEGRAM_DISABLED_MOD_COMMANDS"
TOKEN_KEY = "TELEGRAM_BOT_TOKEN"
CHAT_FIELDS = {"TELEGRAM_MOD_CHAT_ID": False, "TELEGRAM_ADMIN_CHANNEL": True}
PARSE_ENV = """const { readFileSync } = require("node:fs");
const { parseEnv } = require("node:util");
process.stdout.write(JSON.stringify(parseEnv(readFileSync(0, "utf8"))));"""
VALIDATE_CONFIG = """try {
  require("./bot/bot.cjs").readConfig(process.env);
} catch (error) {
  process.stderr.write(error.message);
  process.exitCode = 1;
}"""
COMMAND_CATALOGUE = """const { botCommands } = require("./bot/guide.cjs");
const { moderationCommands } = require("./bot/settings.cjs");
console.log(JSON.stringify({ botCommands, moderationCommands }));"""
PREVIEW_ADMINS = """const { readConfig, createApi } = require("./bot/bot.cjs");
const { adminSources, telegramAdmins } = require("./bot/team.cjs");
async function preview() {
  const config = readConfig(process.env);
  const api = createApi(config.token, AbortSignal.timeout(7000));
  const results = await Promise.all(adminSources(config).map(async ({ chat, label }) => {
    try { return { label, users: (await telegramAdmins(api, chat)).map(member => member.user) }; }
    catch { return { label, error: "Список недоступен. Проверьте права бота и ID." }; }
  }));
  if (typeof config.adminChannel === "string") {
    results.push({ label: "Канал", error: "Выберите канал из списка, чтобы сохранить его постоянный ID." });
  }
  console.log(JSON.stringify({ results, permanent: [...config.adminIds] }));
}
preview().catch(error => { console.error(error.message); process.exitCode = 1; });"""
READ_MANAGED_CHATS = """const { existsSync } = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { readConfig } = require("./bot/bot.cjs");
const { botId } = require("./bot/discovery.cjs");
try {
  const config = readConfig(process.env);
  let chats = [];
  if (existsSync(config.databasePath)) {
    const db = new DatabaseSync(config.databasePath, { readOnly: true });
    try {
      if (db.prepare("SELECT name FROM sqlite_schema WHERE name = 'managed_chats'").get()) {
        chats = db.prepare("SELECT chat_id, title, type, username FROM managed_chats WHERE bot_id = ? ORDER BY title, chat_id").all(botId(config));
      }
    } finally { db.close(); }
  }
  console.log(JSON.stringify(chats));
} catch (error) {
  console.error(error.message);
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
        self.restart_environment = None
        self.already_running = False
        self.closing = False
        self.username = None
        self.values = {}
        self.menu = {}
        self.group_menu = {}
        self.chat_boxes = {}
        self.chat_choices = {name: {} for name in CHAT_FIELDS}
        self.catalogue_loaded = False

        self.window.title("Лис-проводник")
        self.window.geometry("850x760")
        self.window.minsize(750, 675)

        content = ttk.Frame(window, padding=18)
        content.pack(fill="both", expand=True)
        content.columnconfigure(1, weight=1)
        content.rowconfigure(2, weight=2)
        content.rowconfigure(4, weight=1)

        ttk.Label(content, text="Лис-проводник", font=("TkDefaultFont", 20, "bold")).grid(
            row=0, column=0, columnspan=2, sticky="w"
        )
        self.status = tk.StringVar(value="Остановлен")
        ttk.Label(content, textvariable=self.status).grid(row=1, column=0, columnspan=2, sticky="w", pady=(1, 12))

        notebook = ttk.Notebook(content)
        notebook.grid(row=2, column=0, columnspan=2, sticky="nsew", pady=(0, 12))
        for title, fields in PAGES.items():
            panel = ttk.Frame(notebook, padding=12)
            notebook.add(panel, text=title)
            panel.columnconfigure(1, weight=1)
            for row, (name, (label, _)) in enumerate(fields.items()):
                ttk.Label(panel, text=label).grid(row=row, column=0, sticky="w", padx=(0, 12), pady=4)
                value = self.values[name] = tk.StringVar()
                if name in CHAT_FIELDS:
                    field = self.chat_boxes[name] = ttk.Combobox(panel, textvariable=value)
                elif name in OPTIONS:
                    field = ttk.Combobox(panel, textvariable=value, values=list(OPTIONS[name]), state="readonly")
                else:
                    field = ttk.Entry(panel, textvariable=value, show="•" if name == TOKEN_KEY else "")
                field.grid(row=row, column=1, sticky="ew", pady=4)
            if title == "Сообщество":
                self.build_admins(panel, len(fields))
            if title == "Модерация":
                ttk.Label(panel, text="Для допуска нужна закрытая группа и приглашение с заявкой (/modinvite).",
                          wraplength=650).grid(row=len(fields), columnspan=2, sticky="w", pady=8)
            if title == "Опыт":
                ttk.Label(panel, text="Опыт начисляется за текстовые сообщения в настроенной группе. "
                          "Команды, пересылки и повторяющийся текст пропускаются.\n\n"
                          "Администратор может ответить /xp 20 За помощь с обсуждением. "
                          "Причина появится в профиле участника.",
                          wraplength=650).grid(row=len(fields), columnspan=2, sticky="w", pady=8)
        self.command_panel = ttk.Frame(notebook, padding=12)
        notebook.add(self.command_panel, text="Команды")

        actions = ttk.Frame(content)
        actions.grid(row=3, column=0, columnspan=2, sticky="ew", pady=(0, 12))
        ttk.Button(actions, text="Сохранить", command=self.save).pack(side="left", padx=(0, 8))
        self.start_button = ttk.Button(actions, text="Сохранить и запустить", command=self.start)
        self.start_button.pack(side="left")
        self.stop_button = ttk.Button(actions, text="Остановить", command=self.stop, state="disabled")
        self.stop_button.pack(side="left", padx=8)
        self.restart_button = ttk.Button(actions, text="Перезапустить", command=self.restart, state="disabled")
        self.restart_button.pack(side="left")
        self.telegram_button = ttk.Button(actions, text="Открыть бота", command=self.open_bot, state="disabled")
        self.telegram_button.pack(side="right")

        journal = ttk.LabelFrame(content, text="Журнал", padding=8)
        journal.grid(row=4, column=0, columnspan=2, sticky="nsew")
        scrollbar = ttk.Scrollbar(journal)
        scrollbar.pack(side="right", fill="y")
        self.log = tk.Text(journal, state="disabled", wrap="word", yscrollcommand=scrollbar.set, height=6,
                           background="#17233b", foreground="#eef3ff", borderwidth=0, padx=8, pady=6)
        self.log.pack(side="left", fill="both", expand=True)
        scrollbar.config(command=self.log.yview)

        window.protocol("WM_DELETE_WINDOW", self.close)
        self.load_settings()
        if self.values[TOKEN_KEY].get():
            self.refresh_chats(silent=True)
        window.after(100, self.poll)

    def build_admins(self, panel, row):
        actions = ttk.Frame(panel)
        actions.grid(row=row, columnspan=2, sticky="w", pady=6)
        self.chat_refresh = ttk.Button(actions, text="Обновить список чатов", command=self.refresh_chats)
        self.chat_refresh.pack(side="left", padx=(0, 8))
        self.admin_button = ttk.Button(actions, text="Проверить администраторов", command=self.preview_admins)
        self.admin_button.pack(side="left")
        self.chat_hint = tk.StringVar(value="Уже добавленные сообщества можно найти через /connect в чате с Лисом.")
        ttk.Label(panel, textvariable=self.chat_hint, wraplength=680).grid(row=row + 1, columnspan=2, sticky="w", pady=(0, 6))
        self.admin_list = ttk.Treeview(panel, columns=("source", "name", "id"), show="headings", height=5)
        for key, title, width in [("source", "Источник", 115), ("name", "Участник", 360), ("id", "Telegram ID", 140)]:
            self.admin_list.heading(key, text=title)
            self.admin_list.column(key, width=width, stretch=key == "name")
        self.admin_list.grid(row=row + 2, column=0, columnspan=2, sticky="nsew")
        panel.rowconfigure(row + 2, weight=1)
        scroll = ttk.Scrollbar(panel, orient="vertical", command=self.admin_list.yview)
        scroll.grid(row=row + 2, column=2, sticky="ns")
        self.admin_list.configure(yscrollcommand=scroll.set)

    def build_commands(self, catalogue, settings):
        panel = self.command_panel
        defaults = catalogue["botCommands"]
        custom = {item["command"]: item["description"] for item in json.loads(settings[MENU_KEY])} if settings.get(MENU_KEY) else {
            item["command"]: item["description"] for item in defaults
        }
        ttk.Label(panel, text="Меню личного чата · снимите отметку, чтобы скрыть команду из меню").grid(
            row=0, columnspan=2, sticky="w", pady=(0, 8))
        for column in range(2):
            panel.columnconfigure(column, weight=1, uniform="commands")
        for index, item in enumerate(defaults):
            name, description = item["command"], item["description"]
            visible = tk.BooleanVar(value=name in custom)
            title = tk.StringVar(value=custom.get(name, description))
            self.menu[name] = visible, title
            row = ttk.Frame(panel)
            row.grid(row=1 + index // 2, column=index % 2, sticky="ew", padx=(0, 8), pady=2)
            ttk.Checkbutton(row, variable=visible, text="/" + name, width=13).pack(side="left")
            ttk.Entry(row, textvariable=title).pack(side="left", fill="x", expand=True)
        mod_row = 1 + (len(defaults) + 1) // 2
        moderation = ttk.LabelFrame(panel, text="Разрешённые команды в группе", padding=6)
        moderation.grid(row=mod_row, columnspan=2, sticky="ew", pady=(10, 0))
        disabled = {item.strip() for item in settings.get(DISABLED_KEY, "").split(",")}
        for index, name in enumerate(catalogue["moderationCommands"]):
            enabled = self.group_menu[name] = tk.BooleanVar(value=name not in disabled)
            ttk.Checkbutton(moderation, variable=enabled, text="/" + name).grid(row=index // 5, column=index % 5, sticky="w")
        self.catalogue_loaded = True

    def load_settings(self):
        path = self.root / ".env"
        settings = {}
        try:
            if self.node is None:
                raise ValueError("Установи Node.js 22.13 или новее, чтобы запустить бота.")
            if path.exists():
                settings = parse_env(self.node, path.read_text(encoding="utf-8"))
            catalogue = subprocess.check_output(
                [self.node, "-e", COMMAND_CATALOGUE], cwd=self.root, encoding="utf-8", timeout=5,
            )
            self.build_commands(json.loads(catalogue), settings)
        except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError) as error:
            self.append_log(str(error))
        for fields in PAGES.values():
            for name, (_, default) in fields.items():
                value = settings.get(name, os.environ.get(name, default))
                if name in OPTIONS:
                    value = next((label for label, code in OPTIONS[name].items() if code == (value or default)), value)
                self.values[name].set(value)

    def append_log(self, text):
        self.log.configure(state="normal")
        self.log.insert("end", text.rstrip() + "\n")
        if int(self.log.index("end-1c").split(".")[0]) > 500:
            self.log.delete("1.0", "2.0")
        self.log.see("end")
        self.log.configure(state="disabled")

    def settings_values(self):
        values = {name: OPTIONS.get(name, {}).get(field.get(), field.get().strip()) for name, field in self.values.items()}
        for name, choices in self.chat_choices.items():
            values[name] = choices.get(values[name], values[name])
        if self.catalogue_loaded:
            commands = [{"command": name, "description": title.get().strip()} for name, (visible, title) in self.menu.items()
                        if visible.get()]
            values[MENU_KEY] = json.dumps(commands, ensure_ascii=False).replace("'", r"\u0027").replace("`", r"\u0060")
            values[DISABLED_KEY] = ",".join(name for name, enabled in self.group_menu.items() if not enabled.get())
        return values

    def refresh_chats(self, silent=False):
        if not self.node or not self.values[TOKEN_KEY].get().strip():
            if not silent:
                self.chat_hint.set("Сначала укажите токен бота на вкладке «Подключение».")
            return
        self.chat_refresh.configure(state="disabled")
        Thread(target=self.fetch_chats, args=(self.settings_values(),), daemon=True).start()

    def fetch_chats(self, values):
        try:
            path = self.root / ".env"
            saved = parse_env(self.node, path.read_text(encoding="utf-8")) if path.exists() else {}
            environment = {**saved, **os.environ, **values}
            result = subprocess.run(
                [self.node, "-e", READ_MANAGED_CHATS], cwd=self.root, env=environment,
                capture_output=True, encoding="utf-8", timeout=5,
            )
            if result.returncode:
                raise ValueError(result.stderr.strip() or "Не удалось прочитать список чатов.")
            self.messages.put(("chats", json.loads(result.stdout)))
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            self.messages.put(("chat_error", str(error)))

    def show_chats(self, chats):
        current = self.settings_values()
        for name, channel in CHAT_FIELDS.items():
            matching = [chat for chat in chats if (chat["type"] == "channel") == channel]
            labels = [chat["title"] + (" · @" + chat["username"] if chat["username"] else "") for chat in matching]
            counts = {label: labels.count(label) for label in set(labels)}
            choices = {
                (label if counts[label] == 1 else f'{label} · {chat["chat_id"]}'): str(chat["chat_id"])
                for label, chat in zip(labels, matching)
            }
            self.chat_choices[name] = choices
            self.chat_boxes[name].configure(values=list(choices))
            label = next((title for title, chat_id in choices.items() if chat_id == current[name]), current[name])
            self.values[name].set(label)
        self.chat_hint.set(
            "Выберите сообщество из списка. Если его нет, отправьте Лису /connect и обновите список."
            if chats else "Лис пока не видел эти сообщества. Отправьте ему /connect и обновите список."
        )

    def save(self):
        try:
            if self.node is None:
                raise ValueError("Установите Node.js 22.13 или новее.")
            values = self.settings_values()
            if not values[TOKEN_KEY]:
                raise ValueError("Укажите токен от @BotFather.")
            environment = save_settings(self.root, self.node, values)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            messagebox.showerror("Настройки не сохранены", str(error), parent=self.window)
            return None
        self.append_log("Настройки сохранены. Работающий бот применит их при перезапуске.")
        return environment

    def preview_admins(self):
        if not self.node or not self.values[TOKEN_KEY].get().strip():
            messagebox.showerror("Администраторы", "Укажите токен от @BotFather.", parent=self.window)
            return
        values = self.settings_values()
        self.admin_button.configure(state="disabled")
        self.admin_list.delete(*self.admin_list.get_children())
        self.admin_list.insert("", "end", values=("", "Загрузка списка…", ""))
        Thread(target=self.fetch_admins, args=(values,), daemon=True).start()

    def fetch_admins(self, values):
        try:
            result = subprocess.run(
                [self.node, "-e", PREVIEW_ADMINS], cwd=self.root, env={**os.environ, **values},
                capture_output=True, encoding="utf-8", timeout=10,
            )
            if result.returncode:
                raise ValueError(result.stderr.strip() or "Не удалось получить список.")
            data = json.loads(result.stdout)
            rows = [("Постоянный ID", "Добавлен в настройках", user) for user in data["permanent"]]
            for source in data["results"]:
                if "error" in source:
                    rows.append((source["label"], source["error"], ""))
                    continue
                for user in source["users"]:
                    name = " ".join(user[key] for key in ("first_name", "last_name") if user.get(key))
                    if user.get("username"):
                        name += " @" + user["username"]
                    rows.append((source["label"], name, user["id"]))
            self.messages.put(("admins", rows or [("", "Источники не настроены или список пуст.", "")]))
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            self.messages.put(("admins", [("", str(error), "")]))

    def start(self, environment=None):
        if self.process is not None:
            return
        if environment is None:
            environment = self.save()
        if environment is None:
            return
        try:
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
        self.append_log("Запускаю бота…")
        Thread(target=self.read_output, args=(self.process, environment[TOKEN_KEY]), daemon=True).start()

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
            if isinstance(message, tuple):
                kind, rows = message
                if kind in {"chats", "chat_error"}:
                    self.chat_refresh.configure(state="normal")
                    if kind == "chats":
                        self.show_chats(rows)
                    else:
                        self.chat_hint.set(rows)
                    continue
                self.admin_list.delete(*self.admin_list.get_children())
                for row in rows:
                    self.admin_list.insert("", "end", values=row)
                self.admin_button.configure(state="normal")
                continue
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
        if self.restart_environment is not None:
            environment, self.restart_environment = self.restart_environment, None
            self.start(environment)

    def restart(self):
        self.restart_environment = self.save()
        if self.restart_environment is not None:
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
