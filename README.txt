CRUST — игра + сервер для Render
================================

Что внутри
  index.html    игра (Rust: Остров)
  server.js     сервер: отдаёт игру, WebSocket-комнаты, список /rooms
  package.json  зависимость ws, команда запуска
  render.yaml   настройки для Render (необязательно)

Как выложить на Render
  1. Залей все файлы из архива в корень репозитория на GitHub.
  2. Render -> New -> Web Service -> выбери репозиторий.
     Build Command:  npm install
     Start Command:  npm start
     (или New -> Blueprint, он возьмёт render.yaml)
  3. Назови сервис crust-new: тогда адрес будет wss://crust-new.onrender.com,
     как прописано в игре. Если имя другое, добавь в index.html перед игрой:
     <script>window.__WS='wss://ТВОЁ-ИМЯ.onrender.com'</script>
  4. Игра открывается по адресу сервиса: https://ТВОЁ-ИМЯ.onrender.com

Комнаты
  ?room=1..4       серверы выживания
  ?room=pvp1..4    PvP-арены
  ?room=pvp_КОД    приватные комнаты
  Вместимость комнаты 150 игроков (меняется переменной ROOM_CAP).

Адреса
  /rooms     сколько игроков в каждой комнате (для списка серверов)
  /healthz   проверка, что сервер жив

Бесплатный тариф Render засыпает после простоя: первый заход может ждать до минуты.
