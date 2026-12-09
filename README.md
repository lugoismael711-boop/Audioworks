# Readwell

An ebook reader and audiobook player in one, with highlights, notes and audio bookmarks.
It runs in the browser and you can install it like an app. Everything stays on your device.

## Features

**Reading (Kindle-style)**
- EPUB (DRM-free), TXT, Markdown, HTML and PDF
- Page turns by tapping the edges, swiping, arrow keys or the mouse wheel. Tap the middle to hide the toolbars.
- Scroll mode if you prefer it to pages
- Five themes (Light, Paper, Sepia, Dark, Black), five fonts, text size, line spacing, margins and justified text
- Table of contents, search inside the book, a slider to jump anywhere, and a percentage read
- Your place is saved by text position, so it holds when you change the font size or rotate the screen
- Read aloud with your device's voices: it marks the paragraph being read and turns the pages for you

**Listening**
- MP3, M4B, M4A, AAC, OGG, Opus, FLAC and WAV. An audiobook made of many files plays as one book, in order.
- Back 15 s, forward 30 s, previous/next track, speed from 0.75× to 3×, a sleep timer (minutes or end of track)
- Lock-screen and headphone controls (Media Session)
- A mini player at the bottom keeps playing while you move around the app

**AI narrator (optional)**
- Human-sounding narration from OpenAI (`gpt-4o-mini-tts`), with 13 voices and 4 styles (Warm narrator, Calm, Storyteller, Clear & neutral)
- It plays as real audio, so it keeps going with the screen locked and has lock-screen controls. The current paragraph is highlighted and the pages turn on their own.
- Uses your own OpenAI API key (Aa → Read aloud → AI narrator). The key is stored only on that device and sent only to OpenAI.
- About $1 per hour of listening. Narration you've already heard is saved on the device, so listening again is free.

**Read and listen together**
- Select an ebook and its audio files at the same time to make one combined book, or add audio to any book later from its ⋯ menu
- Switch between the page and the player with one tap. Each keeps its own saved position.

**Notes**
- Select text to highlight it in one of four colours or to attach a note
- Add a note about the current page, or a timestamped bookmark with a note while listening
- A notes panel for each book, with filters and tap-to-jump
- A **Notebook** that collects notes from every book, with search
- Export notes as Markdown for one book or for all of them

**Sync across iPhone, iPad and computer (Google Drive)**
- Sign in with Google once on each device. Readwell keeps a **Readwell** folder in your Drive with the ebook files, audiobook tracks, highlights, notes, bookmarks and your place in every book.
- It uses Google's `drive.file` permission, so it can only see the files it created.
- Positions and notes merge between devices: the newest position wins, and notes from every device are kept. If you've read further on another device, it offers to jump there.
- Ebooks download automatically. Audiobook tracks download when you play them, with the next two fetched ahead.

## Run it

It's a static site with no build step and no dependencies. Serve the folder with any web server:

```bash
python3 -m http.server 8000
# then open http://localhost:8000
```

ES modules don't work over `file://`, so opening `index.html` by double-clicking won't work.

### Put it online with GitHub Pages
1. On GitHub, open the repository, then **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to *Deploy from a branch*, **Branch** to `main`, and the folder to `/ (root)`. Click **Save**.
3. After about a minute the app is live at `https://lugoismael711-boop.github.io/Audioworks/`.

GitHub Pages is free for **public** repositories. A private repository needs a paid GitHub plan (Pro) before Pages can be turned on.

### Install on your iPhone, iPad or computer
- **iPhone/iPad (Safari):** open the link, then Share → *Add to Home Screen*. Open it from the icon before adding books.
- **Android (Chrome):** ⋮ → *Install app*
- **Desktop (Chrome/Edge):** the install icon in the address bar

After the first visit it works offline, through the service worker.

## Turning on Google Drive sync (one-time setup)
Sync needs a Google **Client ID**. It's public and not a password. Without it the app still works, just without sync.

1. Go to <https://console.cloud.google.com/> and create a project named **Readwell**.
2. Open **APIs & Services → Library**, find **Google Drive API** and click **Enable**.
3. Open **Google Auth Platform**, then **Get started**. Use the app name *Readwell*, your email, and audience **External**.
4. Under **Data access → Add or remove scopes**, add `.../auth/drive.file`.
5. Under **Audience**, click **Publish app**. The `drive.file` scope doesn't need Google's review.
6. Under **Clients → Create client**, choose **Web application**:
   - **Authorized JavaScript origins:** `https://lugoismael711-boop.github.io`
   - **Authorized redirect URIs:** `https://lugoismael711-boop.github.io/Audioworks/`
7. Copy the **Client ID**, which ends in `.apps.googleusercontent.com`, into `js/config.js` and push.

Sign-in runs entirely in the browser, with no server. Google's sign-ins last about an hour. When the app opens after that, it quickly renews the sign-in with Google in the background. If you read for longer than an hour, the Sync button shows **Reconnect**. Your changes are saved on the device in the meantime.

## Where your data lives
Books, audio, progress and notes are stored in the browser's IndexedDB on each device. If you turn on sync, they're also copied to the Readwell folder in your Google Drive, and nowhere else.
Audiobooks are large, so the app asks the browser for persistent storage. Use **Export** to back up your notes.
Clearing the site's data in the browser deletes your library.

## Project layout
```
index.html          app shell
css/styles.css      themes and layout
js/app.js           UI: library, reader, player, notes, notebook, settings
js/reader.js        pagination engine, text positions, highlights, read-aloud blocks
js/player.js        audiobook player (tracks, speed, sleep timer, media session)
js/importers.js     EPUB / TXT / Markdown / HTML / PDF / audio import
js/zip.js           tiny ZIP reader for EPUB (uses the native DecompressionStream)
js/db.js            IndexedDB storage
js/ui.js            icons, dialogs, helpers
js/sample.js        built-in sample book
js/narrator.js      AI narrator (OpenAI text-to-speech, on-device cache)
js/sync.js          Google Drive sync engine (merge, upload, on-demand download)
js/config.js        Google Client ID for sync
sw.js               offline cache
```

## Ideas for next steps
- Chapter markers inside single-file M4B audiobooks
- Sync between the audiobook and the text (follow-along)
- Flashcards made from highlights
