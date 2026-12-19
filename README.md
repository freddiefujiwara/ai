# ai

A private web app for chatting with Muse or Groq. The app now lives at [freddiefujiwara.com/ai/](https://freddiefujiwara.com/ai/). It used to live at `/muse`. The old path does not redirect.

- The app uses Vue 3 and Vite. It shares design tokens and a staging banner with `/reader` and `/xuexi`.
- Only the owner's Google account can sign in, or the owner can issue a temporary access link (`/ai/#share=<token>`, valid for 30 days; issuing a new one invalidates the old one). The `exchange_session` action in `ai-gas` checks the Google ID token and returns a 30-day session; `shareLogin` exchanges a temporary access token for the same kind of session.
- You can choose Muse or Groq for each chat. `ai-gas` sends Muse requests by email and gets the mailbox address from its `MUSE_EMAIL` script property. After you send a request, the app checks for a reply every five seconds. Groq replies right away. The app tries to call Groq from the browser first and can use `ai-gas` instead. The last engine you chose is saved on your device in `localStorage` as `ai:engine:v1`.
- The chat list refreshes in the background every 60 seconds while it is open. It also refreshes when you come back after leaving it in the background for a while. This is the same approach as `/reader`.
- Chats with unseen replies show an unread dot and a `未読 N` (Unread N) badge. The app stores what you have seen on this device, not on the server. The `localStorage` key is `ai:seen:v1`, with `:staging` added on staging. The session key changed from a key starting with `muse:` to `ai:session:v1`. Sign in again the first time you use the new path.
- During the build, CI replaces `<API>` in `src/config.js` with the URL from the `API` secret. This works the same way as in `/reader`.

## WebMCP (tools for AI agents)

The app registers read-only [WebMCP](https://developer.chrome.com/docs/ai/webmcp) tools on startup (`src/webmcp.js`, `src/webmcpTools.js`), so an AI agent in the browser can read your conversations without clicking through the screen. They use the session you already signed in with and the existing `ai-gas` read actions (`list`, `search`, `result` with `collect=0`). They never send, rename, delete, or mark anything as read, and they do not change the screen.

| Tool | Returns |
| --- | --- |
| `list_conversations` | Conversations, newest first: ID, title, engine, status, and whether a reply is unread on this device (text filter, unread only, limit default 20, max 100) |
| `search_conversations` | Conversations whose messages contain the search text, with a snippet |
| `get_conversation` | One conversation's messages in order (`user` / `assistant`), trimmed, newest 30 by default |
| `list_translations` | Recent translation requests: ID, language codes, status, and the start of the original text |

AI replies are text that someone else wrote, so the tools are also marked as untrusted content. WebMCP is a Chrome origin trial: the tools only appear in Chrome with the WebMCP flag turned on, or after an origin-trial token is added to the page. Other browsers are not affected. If you are not signed in, each tool returns `{ "error": "..." }`.

## Release changes

Open a pull request and test it at `/ai/staging/`. Merge it when it is ready to go live.
