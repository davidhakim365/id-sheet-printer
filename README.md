# ID Sheet Printer

Local web app for printing many ID cards on custom paper.

## Specs

- Card size: **9 × 6 cm** (90 × 60 mm)
- Paper: **200 × 300 mm**
- Layout: **2×5 = 10 IDs per sheet**
- Optional: rotate each ID image 90° without changing the page
- Backs are column-mirrored for a **horizontal flip** (left ↔ right)

## Run locally

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually `http://localhost:5173`).

## Deploy online (free)

Easiest: **Vercel** or **Netlify** (static Vite app, no backend).

### Option A — Vercel

1. Create a GitHub repo and push this project.
2. Go to [vercel.com](https://vercel.com) → **Add New Project** → import the repo.
3. Framework preset: **Vite** (defaults are fine) → **Deploy**.

Or from this folder after installing the CLI:

```bash
npx vercel
```

### Option B — Netlify

```bash
npm run build
npx netlify deploy --prod --dir=dist
```

Images still stay in each visitor’s browser; nothing is uploaded to a server.

## Tayeh Design and Print tab

Upload any PDF (session notes, quizzes, revision booklets) and download it as A4 pages on the
MasterMathematics template: each page is fitted inside the template's white area, with an optional
faint MT logo watermark and the note app's white page box removed. Light and dark backgrounds.
An optional front cover can replace page 1 or be added before it. Its title, topics and pictures are
read from each uploaded file (with `pdfjs-dist`) and can be edited before designing.

Everything runs in the browser with `pdf-lib`; the template images live in `src/assets/page-design/`.

### Saving the print balance online (Supabase)

The print balance and print log can be kept in Supabase so they are safe and the same on every
computer. Without this setup they are saved in the browser only.

1. In Supabase, open **SQL Editor → New query**, paste `supabase/print_balance.sql`, change the
   passcode on its last line to your own, and press **Run**.
2. Paste the **publishable** key (`sb_publishable_…`, or the older "anon public" key) from
   **Project Settings → API Keys** into `src/supabaseConfig.ts` and commit it. That key is meant
   to be public. Never use the secret key (`sb_secret_…`), the `service_role` key or the database
   password there. (Alternatively set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`
   as environment variables, which take priority.)
3. In the tab, type the passcode once per computer. To change the passcode later, run only the
   last statement of the SQL file again with the new one.

### Keeping uploaded PDFs online for 24 hours

Run `supabase/print_files.sql` after `print_balance.sql`, with your passcode in both places on its
last statement. Uploaded PDFs (and their designed result and settings) are then saved in a private
Supabase Storage bucket and can be opened from any computer with the passcode. Files older than
24 hours are deleted the next time the tab is opened. From now on, change the passcode with the
last statement of `print_files.sql`.

## Print workflow

1. Add front images in the order you want them printed.
2. Assign back images in the same order (or add front+back pairs).
3. **Print fronts** — in the print dialog use actual size / 100% scale (not fit-to-page), paper 200×300 mm.
4. Flip the whole stack horizontally (like a book), put it back in the tray.
5. **Print backs (mirrored)** — keep “Reverse back sheet order” on if you flipped the whole stack.

Images stay in your browser only; nothing is uploaded.
