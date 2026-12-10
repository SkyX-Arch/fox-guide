"use strict";

const maxBytes = 512 * 1024;
const noPhoto = () => ({ status: 204 });

async function telegramProfilePhoto(user, api, token, signal, download = fetch) {
  const photos = await api("getUserProfilePhotos", { user_id: user, limit: 1 });
  const sizes = photos?.photos?.[0] ?? [];
  const photo = sizes.filter(item => item.file_id && (item.file_size ?? 0) <= maxBytes)
    .sort((a, b) => a.width - b.width);
  const selected = photo.find(item => item.width >= 96) ?? photo.at(-1);
  if (!selected) return noPhoto();
  const file = await api("getFile", { file_id: selected.file_id });
  if (!/^photos\/[\w-]+\.jpe?g$/i.test(file?.file_path ?? "") || (file.file_size ?? 0) > maxBytes) {
    return noPhoto();
  }
  const response = await download(`https://api.telegram.org/file/bot${token}/${file.file_path}`, {
    signal, redirect: "error"
  });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    return noPhoto();
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > maxBytes) {
      await reader.cancel();
      return noPhoto();
    }
    chunks.push(value);
  }
  const body = Buffer.concat(chunks, length);
  if (length < 3 || body[0] !== 0xff || body[1] !== 0xd8 || body[2] !== 0xff) return noPhoto();
  return { status: 200, body };
}

module.exports = { telegramProfilePhoto };
