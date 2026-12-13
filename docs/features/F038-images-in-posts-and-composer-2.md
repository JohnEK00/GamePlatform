# F038: Images in posts (with F039 composer 2: attachment picker and drafts)

Status: **shipped**. Size: **M** (two S items folded into one round). Areas: backend, frontend, desktop (verification only). Engine: none.

Size breakdown:
- **backend (F038):**
  - migration `0032_f038.sql` (a `post_images` table and three indexes);
  - `process_post_image` in `src/screenshots.rs`, which reuses the F005/F028 decode path and adds EXIF orientation and a downscale;
  - a `data/post-images` store served at `/media/post-images` with the screenshot media headers;
  - `POST /api/post-images` and `DELETE /api/post-images/{id}`, with a new `Limit::PostImage` bucket, the image slots and the busy refund;
  - `images` on `POST /api/posts`, and `Post.images` in the read assembly;
  - file removal in `remove_post`, an expiry sweep for unposted uploads, and the first image in admin report rows and F041 previews;
  - a plan test with statistics present, and an ignored cost test.
- **frontend (F038 + F039):**
  - `Post.images` on every `PostCard` (a 1–4 image grid with a lightbox);
  - composer 2: `Add images` with upload tiles, alt text and paste, an `Attach` picker dialog (games and collections, with search), and device drafts;
  - an image thumbnail on admin post report rows, and two Help entries.
- **desktop:** one verification test. No source changes.

Contracts: `docs/API.md` § F038 additions, `docs/ARCHITECTURE.md` § F038 additions, `docs/GAME_FORMAT.md` § F038 additions (none).

Depends on: F005 (the image pipeline, `IMAGE_SLOTS`, `busy()`, the refund rules, `screenshot_media_headers`), F028 (`process_banner`, the shared forbidden set), F030/F031/F036 (posts, `posts_for`, `remove_post`, pins), F033/review 14 (`GET /api/games?q=` and `GET /api/search/collections`, gated), F041 (post previews), F048 (route focus). All shipped.

**Folded in: F039 (post composer 2).** F038 adds an `Add images` control to the composer. F039 adds an `Attach` control and drafts to the same form. Splitting them would mean rewriting the composer twice. Together they make one backend round (images only; F039 needs no server change) and one frontend round centred on one component.

**Migration: `0032_f038.sql`.** The next free number becomes `0033`.

**Not folded in:**
- **F049 (FTS5 search) and F050 (the tag collections cost).** Both are backend quality work with their own plan and cost tests. The backend round here already has a migration, an image pipeline, two endpoints, a sweep and a plan test. They are paired as the next quality round instead (ROADMAP).
- **Sharing one of your F015 screenshots as a post image** (from the original F038 pitch). That is a server-side copy plus a picker tab, so it becomes **F051**.

## 0. Decisions on ambiguities (read first)
Tests assert the texts, orders, ids and attributes below verbatim. `·` is U+00B7, `…` is U+2026, `“ ”` are U+201C/U+201D, `🖼` is U+1F5BC and `📎` is U+1F4CE. `{k}` is a 1-based image number and `{n}` the number of images. `{name}` is the display name, falling back to the username.

### 0.1 Scope
- **F038:** a post can carry **0–4 images**. Each image is uploaded on its own first (`POST /api/post-images`), which returns an id. `POST /api/posts` then takes the ids, each with optional alt text. Images are re-encoded server-side, shown on every post card as a grid, and open in a lightbox. A post with at least one image may have an empty body.
- **F039:** the composer gets an `Attach` button that opens a picker (your games, your favorites, game search, your public collections and collection search), and a draft per user per device (text and attachment) in `localStorage`.
- **Out of scope this round:**
  - images in replies and comments;
  - editing a post or its images after posting;
  - reordering images (they keep the order they were added in);
  - drag and drop (paste is in);
  - GIF and animated images (an animated WebP becomes its first frame);
  - images in drafts;
  - per-image reports and per-image admin removal (moderation acts on the whole post);
  - sharing an F015 screenshot as a post image (F051);
  - image previews in notifications.

### 0.2 F038: upload rules (`POST /api/post-images`)
- **Types:** PNG, JPEG or WebP, detected by magic bytes (`storage::sniff_image`). The declared `Content-Type` and file name are ignored.
- **Size:** at most **2 MB** (`storage::IMAGE_MAX_BYTES`, `validate_image`). The route has the existing `IMAGE_BODY_LIMIT` (3 MiB) body limit.
- **Dimensions:** 64–4,096 px per side, and the F005 L3 decode budget (80 MiB), exactly as `decode_rgb` checks them today, with the same messages.
- **Processing** (`screenshots::process_post_image`, CPU-bound, in `spawn_blocking` under an `image_slots` permit):
  1. `decode_rgb` (format, dimensions, budget, decode with limits, alpha flattened on black). It is extended to also return the decoder's EXIF orientation (`ImageDecoder::orientation()`, read before `DynamicImage::from_decoder`; `Orientation::NoTransforms` when there is none or it can't be read). The screenshot and banner pipelines ignore the new value, so their output doesn't change.
  2. If the longer side is over **2,048** (`POST_IMAGE_MAX_SIDE`), scale down to fit 2,048 × 2,048, keeping the aspect ratio, with `image::imageops::thumbnail` (the integer area sampler, which allocates only its output; `imageops::resize` isn't used because its float intermediate can exceed the budget).
  3. Apply the orientation to the (possibly scaled) RGB image with `imageops::rotate90/180/270` and `flip_horizontal/vertical`, so phone photos stand upright.
  4. **Full image:** PNG input → PNG (the F005 encoder settings). If that PNG is over **4 MiB** (`POST_IMAGE_PNG_MAX_BYTES`), encode JPEG quality 90 instead. JPEG or WebP input → JPEG quality 90 (`FULL_JPEG_QUALITY`).
  5. **Thumbnail:** fit within **960 × 960** (`POST_THUMB_MAX`; never upscaled) with `imageops::thumbnail`, JPEG quality 80 (`THUMB_JPEG_QUALITY`).
  6. `width`/`height` are the stored full image's size, after scaling and orientation.
- **Metadata:** the encoders write pixels only. No EXIF (so no GPS location), XMP, text chunks or ICC profile survive. The original bytes are never stored.
- **Memory:** besides the decode budget, a permit holds at most two extra 2,048² RGB buffers (12 MiB each) and the encoded outputs.

### 0.3 F038: pending uploads
- An uploaded image is **pending** until a post uses it: a `post_images` row with `post_id` and `position` NULL.
- **Expiry:** a pending image expires **24 hours** after upload (`PENDING_TTL`). An expired image can't be attached.
- **Cap:** at most **8** unexpired pending images per user (`PENDING_MAX`). The check runs before decoding (step 6) and again in the guarded insert (step 10), so concurrent uploads can't exceed it.
- **Cleanup**, with no background task:
  - every upload first deletes up to **20** expired pending images from any user (oldest first: the row, then its files);
  - the startup sweep deletes every expired pending image, plus any file in `data/post-images` without a row, and stray `.*.tmp` files;
  - `DELETE /api/post-images/{id}` lets the uploader discard one pending image at once (the composer's Remove and unmount).
- **Visibility:** pending files are served at their media URLs like posted ones (the ids are random UUIDs). Nothing lists pending images except the response to their own upload.

### 0.4 F038: posts with images (`POST /api/posts`)
- `CreatePostRequest` gains `images?: { id: string; alt?: string | null }[] | null`. `null`, absent and `[]` all mean no images.
- **Body rule change:** when `images` has at least one entry, the body may be empty after trimming (0–500 code points). Without images, the F030 rule (1–500) is unchanged. The message stays `body must be 1–500 characters` in both cases. Every other body rule is unchanged, and F031 replies keep the F030 rule.
- **Order of checks** (F030 steps 1–5 unchanged, then new steps 6–8):
  1. auth → 401;
  2. JSON → 400/422 (a wrong type, for example `images: "x"`, `images: [5]` or `alt: 3`, is a 422 from the extractor);
  3. `Limit::Post` → 429;
  4. body rules → 422 (empty allowed only with images);
  5. attachments → 404/422;
  6. **image list rules**, first failure wins:
     - more than 4 entries → 422 `A post can have at most 4 images`;
     - the same `id` twice → 422 `Each image can be added only once`;
     - each `alt` in list order (§ 0.5) → 422 `alt must be at most 400 characters` or `alt must be plain text`;
  7. one `BEGIN IMMEDIATE` transaction:
     - the F030 guarded insert (0 rows → 422 `You can post at most 25 times in 24 hours`);
     - for each image in list order, `ATTACH_IMAGE_SQL` with `position` = its index (0–3). 0 rows (unknown id, uploaded by someone else, already posted, or expired) → roll back and 422 `Image {k} is no longer available; upload it again`;
     - the `postCreated` event;
     - commit;
  8. 201 with the `Post`, whose `images` are in list order.
- A rejected post leaves its images pending, so the composer can retry.
- Images and a game or collection attachment can be combined.

### 0.5 F038: alt text rules
Each image's `alt`, applied in this order:
1. `null` or absent → `""`. The text is trimmed (Rust `str::trim`).
2. At most **400** code points → else 422 `alt must be at most 400 characters`.
3. No character from the shared forbidden set (`users::is_forbidden_label_char`). Unlike post bodies, `\n` isn't allowed either: alt text is one line. → else 422 `alt must be plain text`.

Alt text is optional. It is stored as the result of step 1 and returned as `PostImage.alt` (`""` = none). The composer nudges for it (§ 0.11) but never requires it.

### 0.6 F038: storage and media
- **Files:** `DATA_DIR/post-images/{id}.{png|jpg}` (the full image) and `{id}_t.jpg` (the thumbnail), written with the F005 temp-file-and-rename helper. On a failure, neither file is left behind.
- **URLs:** `imageUrl` = `/media/post-images/{id}.{ext}`, `thumbUrl` = `/media/post-images/{id}_t.jpg`. There is no `?v=`, because an id's bytes never change.
- **Headers:** `/media/post-images` uses `screenshot_media_headers`, unchanged:
  - `Cache-Control: public, max-age=3600` on 200/304, and `no-store` on anything else (a 404 after a delete);
  - `X-Content-Type-Options: nosniff`;
  - `Content-Security-Policy: sandbox`.

  `ServeDir` supplies `Content-Type` (`image/png` or `image/jpeg`) and `Last-Modified`.

### 0.7 F038: moderation and deletes
- **Deleting a post** (the author's `DELETE /api/posts/{id}`, an admin's, or the report action `delete`): `remove_post` reads the post's image ids inside its transaction, deletes the post (the `post_images` rows cascade), commits, and then removes each image's files (best effort). The F041 preview cache is still cleared.
- **Admin report rows for posts:** `targetImageUrl` and `targetImageFullUrl` are the post's first image's `thumbUrl` and `imageUrl` while it exists, else null. A post report's `targetPreview` for a post with an empty body is `Image post`.
- `clearProfile` doesn't touch posts or their images (the F030 rule).
- There's no per-image report or removal: an admin deletes the post.

### 0.8 F038: what posts return and where images show
- `Post.images: PostImage[]`, 0–4, in position order, the same for every viewer. Older servers omit it: treat it as `[]`.
- Every `PostCard` shows the images: profile Posts section and Overview shelf, the pinned slot, the permalink, the feed (`postCreated`), and the F044 posts sections on game and collection pages (`hideAttachment` hides only the attachment card, not the images).
- **Order inside the card:** head, body (omitted when the body is empty), **images**, attachment card, actions.
- The permalink's sr-only `h1` (`Post by {name}`) and every other text are unchanged.

### 0.9 F038: link previews (F041)
For `/p/{id}`, the image choice becomes, in order:
1. the post's **first image**: `I` = its `imageUrl` (full size), `A` = its alt text after `clean(alt, 200)`, or `T` when that is empty; card `summary_large_image`;
2. the F041 rule: a visible attachment's image, else the author's avatar.

When the body is empty, `D` = `{N} shared an image.` (1 image) or `{N} shared {n} images.` (2–4), where `N` is the F041 person name. Everything else in F041 is unchanged, including the cache (deletes already clear it).

### 0.10 F038: images on cards (`PostImages`)
- `<div className="pf-post-images" data-count={n}>` directly after the body.
- **Cells:** for each image, `<button type="button" className="pf-post-images__cell" aria-label={postImageLabel(k, n, alt)}>` containing `<img src={api.url(thumbUrl)} alt="" loading="lazy" decoding="async" width={width} height={height} />`. When `alt` isn't empty, the cell also has `<span className="pf-post-images__alt" aria-hidden="true">ALT</span>`.
- `postImageLabel(k, n, alt)`:
  - `n === 1`: `View image` or `View image: {alt}`;
  - otherwise: `View image {k} of {n}` or `View image {k} of {n}: {alt}`.
- **Layout** (CSS grid, `gap: 4px`, `border-radius: var(--pf-radius)`, `overflow: hidden`, `margin-top: 12px`, full card width):
  | `data-count` | Grid | Box | Image fit |
  |---|---|---|---|
  | 1 | one cell | `aspect-ratio` = `min(2, max(0.8, width / height))` as an inline style, `max-height: 560px` | `object-fit: contain` on `var(--pf-surface-2)` |
  | 2 | 2 columns | `aspect-ratio: 2 / 1` | `cover` |
  | 3 | 2 columns × 2 rows; the first cell spans both rows | `aspect-ratio: 16 / 9` | `cover` |
  | 4 | 2 × 2 | `aspect-ratio: 16 / 9` | `cover` |
- **Broken image** (`onError`, for example after a moderation delete): that cell becomes `<div className="pf-post-images__cell is-broken"><span className="pf-muted pf-small">Image unavailable</span></div>`. It isn't a button. If the lightbox reaches that image (by the arrows from another one), its figure shows the same `Image unavailable` text instead of the `img`.
- **Lightbox** (`PostImageLightbox`): opened by a cell, at that image.
  - `<div className="pf-modal-backdrop">` with `<div className="pf-modal pf-modal--wide pf-lightbox" role="dialog" aria-modal="true" aria-labelledby={titleId}>`, using `useModal` (Escape and the backdrop close it, and focus returns to the cell that opened it).
  - `<h2 id={titleId} className="pf-sr-only">Image {k} of {n}</h2>` (with one image: `Image`).
  - `<figure className="pf-lightbox__figure"><img src={api.url(imageUrl)} alt={alt || "Image {k} of {n} from a post by {name}"} width height /></figure>`; with one image the fallback is `Image from a post by {name}`. When `alt` is set, a `<figcaption className="pf-lightbox__caption">{alt}</figcaption>` shows it.
  - Actions (`.pf-shot-dialog__actions`): `←` (`aria-label="Previous image"`) and `→` (`aria-label="Next image"`), both `aria-disabled` at the ends and absent when `n === 1`; ArrowLeft/ArrowRight move too. Then `Open image` (`<a href={api.url(imageUrl)} target="_blank" rel="noopener">`) and `Close`.
  - There is no delete or report in the lightbox: those are post actions on the card.

### 0.11 F038 + F039: composer 2 (`PostComposer`)
The form keeps `className="pf-panel pf-post-composer"` and `aria-label="New post"`. Its children, in order:
1. the sr-only label `Post text` and the textarea (unchanged, including Ctrl/Cmd+Enter);
2. **draft line** (§ 0.14), when a draft was restored;
3. `Loading attachment…` status (unchanged);
4. **image tiles**, when there is at least one: `<ul className="pf-post-composer__images" aria-label="Images">`;
5. the attachment preview with `✕ Remove` (unchanged);
6. the hint `<p className="pf-field__hint" id={hintId}>Add up to 4 images and attach a game or collection.</p>` (`POST_COMPOSER_HINT`), shown only while there are no images and no attachment, and referenced by the textarea's `aria-describedby` only then;
7. the `Alert`;
8. the footer `.pf-post-composer__foot`: `.pf-post-composer__tools` (the two buttons below), then the counter, then `Post`;
9. `<p className="pf-sr-only" role="status" aria-live="polite">` for upload announcements.

**Buttons in `.pf-post-composer__tools`** (`pf-btn pf-btn--ghost pf-btn--sm`):
- `<span aria-hidden="true">🖼</span> Add images`. It clicks a hidden `<input type="file" accept="image/png,image/jpeg,image/webp" multiple className="pf-sr-only" tabIndex={-1} aria-hidden="true">`. With 4 images it is `aria-disabled="true"` (never `disabled`). Pressing it then shows `You can add up to 4 images.` in the Alert.
- `<span aria-hidden="true">📎</span> Attach` (`aria-haspopup="dialog"`) opens the § 0.13 dialog. With an attachment set it reads `📎 Change attachment`.

**Adding files** (the file input, or **paste** into the textarea):
- Paste: when `clipboardData.files` holds files, they are added. The default paste is prevented only when `clipboardData.getData("text/plain")` is empty, so mixed clipboards still paste text.
- Each file is checked in order. A failure skips that file and shows the **first** message in the Alert:
  - not `image/png`, `image/jpeg` or `image/webp` (an empty `type` falls back to the extension: `.png`, `.jpg`, `.jpeg`, `.webp`, case-insensitive) → `{file name} isn't a PNG, JPEG or WebP image.`;
  - over 2 MB (2,097,152 bytes) → `{file name} is larger than 2 MB.`;
  - no room left (4 tiles) → `You can add up to 4 images.` The files that fit are still added.
- The input's value is reset after each pick, so the same file can be picked again.

**Tiles.** Each `<li className="pf-post-composer__image" data-state={state}>`:
- a preview `<img alt="">`: a `URL.createObjectURL(file)` until the upload succeeds, then the server's `thumbUrl`. The object URL is revoked on success, removal and unmount;
- the state text:
  | `state` | Text |
  |---|---|
  | `queued` | `Waiting…` |
  | `uploading` | `Uploading… {p}%` (`p` from the upload progress, 0 before the first event) |
  | `ready` | none; `ALT` badge (`.pf-post-composer__alt`) when it has alt text |
  | `failed` | the error (`errorMessage(err)`), plus `Retry` (`aria-label="Retry uploading image {k}"`) |
- buttons: `Add description` / `Edit description` (`aria-label="Add description to image {k}"` / `"Edit description of image {k}"`, `aria-haspopup="dialog"`, only when `ready`; opens § 0.12), and `✕` (`aria-label="Remove image {k}"`).

**Uploads** run **one at a time**, in the order added (`api.uploadPostImage(file, onProgress)`). Announcements in the composer's status region: `Image {k} uploaded.` on success, `Image {k} didn't upload: {message}` on failure. A 503 (server busy) is a normal failure with `Retry`.

**Removing a tile:** a `ready` tile is deleted on the server (`api.deletePostImage(id)`, best effort, errors ignored). An `uploading` tile is deleted once its upload resolves. Focus moves to the remove button of the tile now at that position, else the previous tile's, else `Add images`.

**Post button:** disabled while `(n === 0 && ready === 0) || n > 500 || busy || attaching || queued + uploading > 0`. On submit:
- any `failed` tile → Alert `Remove or retry the images that didn't upload.`, no request;
- the F030 client body checks, unchanged;
- the request is `{ body: normalizePostBody(text), gameId?, collectionId?, images? }`. `images` is `[{ id, alt }]` for the ready tiles in order, and is omitted when there are none.

**On success** (F030 rules, plus): the tiles are cleared without server deletes, and the draft is removed. **On failure:** the Alert shows the server message, and tiles stay (for example `Image 2 is no longer available; upload it again`).

**Unmount:** every tile that has, or later gets, a server id is deleted (best effort), and object URLs are revoked.

### 0.12 F038: the description dialog (`AltTextDialog`)
- `role="dialog" aria-modal="true"` with `useModal`. Its title is `<h2>Describe image {k}</h2>`.
- It contains the tile preview (`alt=""`, max 240 px tall), then:
  - `<label>Description</label>` and a `<textarea className="pf-input" rows={3}>` (autofocused);
  - the hint `Say what the image shows for people who can't see it. Up to 400 characters.`;
  - the counter `{n} / 400`, or `{n} / 400 · {n − 400} too many` with `is-over`;
  - an `Alert` slot;
  - `Save` (primary, disabled while over 400) and `Cancel`.
- Typed or pasted `\r\n`, `\r` and `\n` become spaces at once (`normalizeAltText`). Enter without Shift saves.
- Save checks the forbidden set (`isForbiddenLabelCodePoint`): on failure, the Alert shows `Remove tabs, control characters and invisible formatting characters.` (`POST_CHARS_MESSAGE`). Otherwise the trimmed text is stored on the tile, and an empty text removes the description.
- Focus returns to the tile's description button (whose label changes to `Edit description …`).

### 0.13 F039: the attach dialog (`AttachDialog`)
- `role="dialog" aria-modal="true"` with `useModal`, `className="pf-modal pf-attach-dialog"`. The title is `<h2>Attach a game or collection</h2>`.
- `Tabs` with `id="pf-attach"`, `label="Attachment type"` and the items `Games` and `Collections`. It opens on `Collections` when the current attachment is a collection, and on `Games` otherwise.
- **Games panel:**
  - `<input type="search" className="pf-input" aria-label="Search games" placeholder="Search published games…">`, focused when the dialog opens.
  - **Empty query:** two lists, each with its `h3`, hidden when empty:
    - `Your games`: `api.listGames({ owner: "me", sort: "new", perPage: 24 })`, keeping `published !== false`;
    - `Your favorites`: `api.listMyFavorites({ perPage: 24 })`, keeping published games not already in `Your games`.

    Both empty → `<p className="pf-muted">Search for a game to attach.</p>`.
  - **Query** (trimmed, 1–100 code points, debounced 300 ms; earlier requests are aborted): `api.listGames({ q, sort: "relevance", perPage: 10 })`. No results → `No games match “{q}”.`
- **Collections panel:**
  - `<input type="search" className="pf-input" aria-label="Search collections" placeholder="Search public collections…">`, focused when the tab is chosen.
  - **Empty query:** `Your collections`: `api.listMyCollections()`, keeping `visibility === "public"`. When you have private collections, the note `Private collections can't be attached.` follows the list. No public ones → `You have no public collections. Make one public on its page to attach it.`
  - **Query:** `api.searchCollections({ q, perPage: 10 })`. No results → `No collections match “{q}”.`
- **Rows** (`<ul className="pf-attach-list">`, `<li className="pf-attach-row">`):
  - games: `Thumbnail` (64 px wide, 16:9, `alt=""`), `<strong>{title}</strong>`, `<span className="pf-muted pf-small">by {owner name}</span>`;
  - collections: `CollectionCover` (64 px), `<strong>{title}</strong>`, `<span className="pf-muted pf-small">{gameCount} game(s) · by {owner name}</span>`;
  - then `<button className="pf-btn pf-btn--sm">Attach</button>` with `aria-label="Attach {title}"`. The current attachment's button reads `Attached`, is `aria-disabled="true"` and does nothing.
- **States:** a `Spinner` row while loading. On an error, `LoadError` with Retry; a 503 from search shows `Search is busy; try again in a moment.` with Retry.
- **Choosing** sets the attachment (replacing any), closes the dialog, focuses the composer's textarea, and removes `?attach` from the URL (`replace`). `Cancel` and Escape close it, and focus returns to `Attach`.
- Picking uses the row's summary as is. If the target became unavailable, the server's 404/422 shows in the composer's Alert on Post.

### 0.14 F039: drafts
- **Where:** `localStorage["webgame.posts.draft.{userId}"]` (`POST_DRAFT_KEY_PREFIX` + the signed-in user's id). Every access is wrapped in `try`/`catch`: with storage disabled or full, drafts quietly do nothing.
- **What is kept:** `{ "v": 1, "body": string, "attach": { "type": "game" | "collection", "id": string } | null, "savedAt": RFC3339 }`. The body is the raw textarea text. **Images and alt texts are never kept**, because uploads expire after 24 hours.
- **Saving:** 500 ms after the last change to the text or attachment (not on the initial restore), flushed on unmount and on `pagehide`. When the normalised text is empty and there is no attachment, the key is removed instead.
- **Restoring:** on mount, when the textarea is empty:
  - the body is restored;
  - the attachment is restored unless `?attach=` is present (the URL wins). It is loaded like `?attach=`, but a failure drops it silently and saves the draft without it;
  - the line `<p className="pf-post-composer__draft pf-muted pf-small">Draft restored. <button type="button" className="pf-linkbtn">Discard draft</button></p>` shows until you post or discard;
  - focus isn't moved (F048 keeps its page rule).
- **Discard draft:** clears the text and the attachment (tiles stay), removes the key and `?attach`, hides the line and focuses the textarea.
- **Invalid or old drafts:** invalid JSON, a wrong shape, `v !== 1`, or `savedAt` more than **30 days** ago → the key is removed and nothing is restored.
- **Cleared:** after a successful post, after Discard draft, and on **Log out** (`AuthProvider.logout` removes the signed-in user's key).
- Two tabs editing at once: the last save wins. There is no cross-tab sync.

### 0.15 Admin
- A `post` report row with `targetImageUrl` shows the same thumbnail link as screenshot rows (`pf-report-row__thumb`, 120 px, opening `targetImageFullUrl`), with `alt="Reported post image"`, before the quote.
- A row without an image is unchanged.

### 0.16 Help (`pages/HelpPage.tsx` `HELP_TOPICS`, topic `posts`)
Two entries go directly after `Can I keep a post at the top of my profile?`:
- q: `Can I add images to a post?`
  a: `Yes, up to 4 PNG, JPEG or WebP images per post, each up to 2 MB. Choose Add images in the composer, or paste an image into the text field. Add a description to each image so people using screen readers know what it shows. Images are re-encoded, and metadata such as location is removed.`
- q: `Is an unfinished post kept?`
  a: `Yes. The text and the attached game or collection are kept on this device until you post or discard them. Images aren't kept, so add them again when you come back. Logging out removes the draft.`

### 0.17 Responsive behaviour and empty states
- **Card grid:** the same layouts at every width (they scale with the card). At ≤ 640 px the single-image `max-height` is `420px`.
- **Composer:** tiles are 96 × 96 px (`object-fit: cover`) in a wrapping row with an 8 px gap. At ≤ 640 px, tiles are 72 × 72 px, `.pf-post-composer__tools` takes its own full-width row above the counter, and Post stays full width (F030).
- **Attach dialog:** at ≤ 640 px it uses the existing full-width `pf-modal` rules. Rows keep the thumbnail left, and the `Attach` button wraps under the text below 400 px.
- **Lightbox:** the existing `.pf-lightbox` rules (the image fits the viewport).
- **Empty states:** no images → no grid. The picker's empty texts are in § 0.13. There is no new page and no new page-level empty state.

### 0.18 Desktop
- No source changes. Images are `api.url(...)` absolute on the configured server. The `tauri.conf.json` CSP `img-src` already allows `http:`, `https:` and `blob:` (object-URL previews).
- `<input type="file">` and paste work in the Tauri webview. `Open image` uses `target="_blank"`, so `external.rs` opens it in the system browser.

## 1. Goal and user stories
Goal: posts can show what people are making and playing, and writing a post no longer depends on visiting the right page first or finishing it in one sitting.

- As a creator, I post a dev log with two work-in-progress screenshots from my disk, each with a description, and my followers see them in their feed.
- As a player, I paste a photo of my high score into the composer and post it with no text.
- As a phone user, my photo shows the right way up, and its location metadata is gone.
- As a writer, I open Attach, search "kiln", and attach Kiln Clash without leaving my profile.
- As a curator, I attach my public collection from the picker.
- As a writer, I start a post, go to another page, and my text and attachment are still there when I come back.
- As a screen-reader user, each image is a button that reads its description, and the lightbox reads it too.
- As an admin, a reported post with images shows its first image in the queue, and deleting the post deletes the files.
- As someone sharing a link, an image post's preview card shows its first image.

## 2. UX notes
- **Cards:** the image grid sits between the text and the attachment card, so text-first posts still read text-first. The `ALT` badge is small (10 px uppercase, `var(--pf-surface)` at 85% on the image's bottom-left, 4 px radius), as on other platforms, to show which images are described.
- **Composer:** uploads start as soon as files are picked, so the Post button is usually ready by the time the text is. Tiles show progress, so slow connections aren't a mystery.
- **Picker:** search is the main path; your own games and favorites are the zero-typing path. Rows use the same thumbnail and owner line as post attachment cards, so the choice looks like the result.
- **Drafts** are quiet: one muted line with a way out.
- **Styles:** existing tokens only, and no animations beyond the existing spinner.

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F038 additions:**
  - types `PostImage`, `PostImageUpload`, `CreatePostImageRef`; `Post.images`; `CreatePostRequest.images`;
  - endpoints `POST /api/post-images` and `DELETE /api/post-images/{id}`;
  - the changed `POST /api/posts` (body rule, image steps and messages), report rows for posts, the F041 post preview change;
  - `Limit::PostImage`, media paths and headers.
- **ARCHITECTURE.md § F038 additions:** migration `0032_f038.sql` (normative SQL), `process_post_image`, the storage layout, the statements with their index forms, the sweeps, `remove_post`, the plan and cost tests, the UI modules and ownership.
- **GAME_FORMAT.md § F038 additions:** none.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration** `migrations/0032_f038.sql`: copy ARCHITECTURE § F038 "Migration" verbatim. Never edit `0001`–`0031`.
2. **`src/storage.rs`:**
   - `pub fn post_images_dir(&self) -> PathBuf` (`root/post-images`), created in `ensure_dirs`;
   - the layout comment gains `data/post-images/{id}.{png|jpg}, data/post-images/{id}_t.jpg   (F038)`.
3. **`src/screenshots.rs`:**
   - constants `POST_IMAGE_MAX_SIDE: u32 = 2048`, `POST_THUMB_MAX: u32 = 960`, `POST_IMAGE_PNG_MAX_BYTES: usize = 4 * 1024 * 1024`;
   - `fit_size(w, h, max) -> (u32, u32)`, with `thumb_size(w, h)` becoming `fit_size(w, h, THUMB_MAX)` (its tests unchanged);
   - `decode_rgb` returns the orientation too (§ 0.2 step 1). `process_screenshot` and `process_banner` ignore it;
   - `pub fn process_post_image(bytes: &[u8]) -> Result<Processed, AppError>` (§ 0.2);
   - generalise the file helpers: `write_image_set(dir: &Path, id, p: &Processed)` and `remove_image_set(dir: &Path, id)`. `write_screenshot_files` and `remove_screenshot_files` call them with `screenshots_dir()`, unchanged in behaviour. `id_of_file` is reused for the sweep;
   - `post_image_url(id, ext)` and `post_thumb_url(id)` (§ 0.6).
4. **`src/ratelimit.rs`:** `Limit::PostImage`, with the doc `/// F038 post image uploads (`POST /api/post-images`; own bucket, separate from `Image`): 30/hour, per user` and the quota `(30, Duration::from_secs(3600))`.
5. **`src/routes/post_images.rs`** (new; `pub mod post_images;`):
   - constants `PENDING_MAX: i64 = 8`, `PENDING_TTL_HOURS: i64 = 24`, `EXPIRED_SWEEP_BATCH: i64 = 20`;
   - the SQL constants from ARCHITECTURE § F038 (`PENDING_COUNT_SQL`, `PENDING_INSERT_SQL`, `EXPIRED_PENDING_SQL`, `DELETE_PENDING_SQL`);
   - `PostImageUpload` (serde, camelCase);
   - **`upload_post_image`** (🔒), in this order:
     1. auth (401);
     2. `limit_user(Limit::PostImage)` (429);
     3. multipart: field `image`, others ignored; missing or empty → 422 `image file is required`;
     4. `validate_image(&bytes, "image")` (413 / 422);
     5. `sweep_expired_pending(&state, EXPIRED_SWEEP_BATCH)`: errors are logged at `warn` and ignored;
     6. `PENDING_COUNT_SQL` ≥ 8 → 422 `You have 8 images waiting to be posted; post or remove some first`;
     7. `image_slots.try_acquire_owned()`, else refund + `busy()`;
     8. `spawn_blocking(process_post_image)`: a 422 stays charged; a 5xx or a join error refunds;
     9. `write_image_set(post_images_dir)`: an error refunds;
     10. `PENDING_INSERT_SQL`: a DB error removes the files, refunds and fails; 0 rows removes the files → the step 6 422 (charged);
     11. 201 `PostImageUpload` (`expiresAt` = `createdAt` + 24 h, RFC3339 millis Z).
   - **`delete_post_image`** (🔒): `DELETE_PENDING_SQL` (`?1` id, `?2` caller). 0 rows → 404 `Image not found`. Otherwise remove the files and return 204. No rate limit.
   - **`pub async fn sweep_expired_pending(state, limit: i64) -> AppResult<usize>`:** `EXPIRED_PENDING_SQL` (`limit` `-1` = all, SQLite's "no limit"). For each id, delete the row with `DELETE FROM post_images WHERE id = ?1 AND post_id IS NULL`, and only when that deleted a row, remove its files.
6. **`src/routes/posts.rs`:**
   - `pub fn validate_post_text(raw: &str, allow_empty: bool) -> AppResult<String>`, with `validate_post_body(raw)` = `validate_post_text(raw, false)` (replies keep calling it);
   - `pub fn validate_alt(raw: Option<&str>) -> AppResult<String>` (§ 0.5);
   - `POST_IMAGES_MAX: usize = 4`, `ALT_MAX: usize = 400`;
   - `CreatePostBody.images: Option<Vec<CreatePostImageRef>>` (`#[serde(default)]`), with `CreatePostImageRef { id: String, #[serde(default)] alt: Option<String> }`;
   - `PostImage` (serde) and `Post.images: Vec<PostImage>` (doc: "F038: 0–4 images in position order");
   - `create_post` gains § 0.4 steps 4 (`allow_empty`), 6 and 7 (`ATTACH_IMAGE_SQL` per image inside the existing `BEGIN IMMEDIATE` transaction, after the guarded insert and before the event);
   - `posts_for` runs `POST_IMAGES_FOR_SQL` once per call with the rows' ids (it is the fifth fixed query), groups in Rust by `post_id` and sorts by `position`;
   - `remove_post` runs `POST_IMAGE_IDS_SQL` inside its transaction and removes the files after commit (§ 0.7).
7. **`src/routes/reports.rs`:**
   - `REPORT_SELECT` gains the `LEFT JOIN post_images pi INDEXED BY idx_post_images_post_pos ON r.target_type = 'post' AND pi.post_id = r.target_id AND pi.position = 0`, plus `pi.id AS pi_id, pi.ext AS pi_ext`;
   - `report_from_row` fills `target_image_url`/`target_image_full_url` from it for posts;
   - the `"post"` create branch stores `Image post` as the preview when the body is empty;
   - the field docs mention F038.
8. **`src/previews.rs`:** `POST_IMAGES_PREVIEW_SQL`, and the § 0.9 image and description rules in the `Post` arm. `PreviewMeta`'s shape is unchanged.
9. **`src/lib.rs`:**
   - `sweep_stale_files` also calls `sweep_post_image_files`: `sweep_expired_pending(state, -1)`, then files in `post_images_dir` without a row (by `id_of_file`) and `.*.tmp` files;
   - its doc comment names F038.
10. **`src/routes/mod.rs`:**
    - `.route("/post-images", post(post_images::upload_post_image).layer(image_limit))`;
    - `.route("/post-images/{id}", delete(post_images::delete_post_image))`;
    - `.nest_service("/media/post-images", …)` with `screenshot_media_headers`, like banners.
11. **`backend/README.md`:** the storage layout line and the `Limit::PostImage` row.
12. **Existing tests:** add `"images": []` where suites compare whole `Post` objects (`tests/f030.rs`, `f031.rs`, `f036.rs`, `f043.rs`, if they do). No other assertion changes. `tests/f041.rs` keeps passing (posts without images behave as before).
13. **`tests/f038.rs`** (§ 6).

**Acceptance:** from `backend/`: `CARGO_INCREMENTAL=0 cargo test -j 2` (every suite), `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`, then `cargo test --release --test f038 -- --ignored --nocapture f038_cost`, with its numbers in the hand-off. No new crates.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **Types** (`api/types.ts`, exported from `index.ts`):
   - `PostImage`, `PostImageUpload` and `CreatePostImageRef` per API § F038;
   - `Post.images?: PostImage[]` (doc: "F038. Older servers omit it: no images.");
   - `CreatePostRequest.images?: CreatePostImageRef[] | null`.
2. **Client** (`api/client.ts`):
   - `uploadPostImage(file: Blob, onProgress?: UploadProgress): Promise<PostImageUpload>` (multipart field `image`, `this.upload("POST", "/api/post-images", …)`);
   - `deletePostImage(id: string): Promise<void>`.
3. **Pure helpers:**
   - **`posts.ts`** (ASCII-only, as today):
     - constants `POST_IMAGES_MAX = 4`, `POST_IMAGE_ALT_MAX = 400`, `POST_IMAGE_MAX_BYTES = 2097152`, `POST_IMAGE_TYPES`;
     - `POST_COMPOSER_HINT` moves here with the § 0.11 text, re-exported from `PostComposer.tsx` for compatibility;
     - `postImagesOf(post): PostImage[]` (valid entries only: string `id`, `imageUrl`, `thumbUrl` and `alt`, positive `width`/`height`; at most 4);
     - `postImageLabel(k, n, alt)`, `postImageFallbackAlt(k, n, name)`, `singleImageRatio(w, h)`;
     - `checkPostImageFile(file): string | null` (§ 0.11 type and size messages);
     - `normalizeAltText(raw)`, `validateAltText(raw): string | null`;
     - `canSubmitPost({ length, ready, pending, busy, attaching })`.
   - **`postDraft.ts`** (new): `POST_DRAFT_KEY_PREFIX = "webgame.posts.draft."`, `POST_DRAFT_MAX_AGE_DAYS = 30`, `type PostDraft`, `readPostDraft(userId, now?)`, `writePostDraft(userId, draft)`, `clearPostDraft(userId)`. All guarded with try/catch (§ 0.14).
4. **Components:**
   - **`components/PostImages.tsx`** (new): `PostImages({ post })` and `PostImageLightbox` (§ 0.10).
   - **`components/PostCard.tsx`:** render `PostImages` after the body. `PostBody` is skipped when the body is empty.
   - **`components/AltTextDialog.tsx`** (new): § 0.12.
   - **`components/AttachDialog.tsx`** (new): § 0.13. It exports `type Attached` (moved from `PostComposer`).
   - **`components/PostComposer.tsx`:** § 0.11 and § 0.14. Keep the existing props. The tiles live in a `usePostImageUploads()` hook in the same file.
5. **`context/auth.tsx`:** `logout` calls `clearPostDraft(user.id)` for the signed-in user before clearing it.
6. **`pages/AdminPage.tsx`:** § 0.15.
7. **`pages/HelpPage.tsx`:** § 0.16.
8. **Styles** (`styles.css`): add `.pf-post-images` (with `[data-count]`, `__cell`, `.is-broken`, `__alt`), `.pf-post-composer__tools`, `__images`, `__image` (with `[data-state]`), `__alt`, `__draft`, `.pf-attach-dialog`, `.pf-attach-list`, `.pf-attach-row`, plus the § 0.17 640 px and 400 px rules. Existing tokens only.
9. **Exports** (`index.ts`): `PostImages`, `PostImageLightbox`, `AttachDialog`, `AltTextDialog`, every new `posts.ts` and `postDraft.ts` export, and the new types.
10. **README** (`packages/ui/README.md`): a short "Post images and drafts" note and the new exports.
11. **Tests** (§ 6). Update `PostComposer.test.tsx` for the new hint text and footer. Don't weaken any F030/F031/F036/F048 focus assertion.

**Acceptance:** `npm test -w @webgame/ui` (twice), `npm run typecheck -w @webgame/ui`, `npm run build:ui`, `npm run build:web`, `npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
1. **`src/__tests__/f038.desktop.test.tsx`**, following `f041.desktop.test.tsx` (real `App`, hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch` and Tauri, signed in as `mia`). Skip it with `HAS_F038_UI = "PostImages" in ui` until the built UI has it. Assert:
   - on `#/p/p1` (a post with 2 images, one with alt `Boss arena`):
     - two cells labelled `View image 1 of 2: Boss arena` and `View image 2 of 2`;
     - each `img` `src` is absolute on `http://192.168.1.5:8080/media/post-images/…_t.jpg` and allowed by the `tauri.conf.json` `img-src` (the `imgAllowed` approach);
     - clicking the first cell opens a dialog with the `h2` `Image 1 of 2` and the caption `Boss arena`; Escape closes it and focus returns to the cell;
   - on `#/u/mia/posts`:
     - the composer has `Add images` and `Attach`;
     - with `localStorage["webgame.posts.draft.{mia's id}"]` set to a valid draft, the textarea holds its body and `Draft restored.` shows;
     - `Discard draft` empties the textarea and removes the key.
2. No source, menu or README changes.

**Acceptance:** `npm run build -w @webgame/desktop`, `npm test -w @webgame/desktop`, `cd apps/desktop/src-tauri && cargo test` and `cargo clippy --all-targets -- -D warnings`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": the Posts bullet gains "up to 4 images per post with descriptions, an attachment picker and drafts on the device".
- ROADMAP: F038 → shipped; F039 → shipped (folded into F038).

### Sequencing
- backend-dev and frontend-dev run in parallel against API § F038 (the frontend mocks the endpoints).
- desktop-dev runs after frontend-dev, because its test needs the built `@webgame/ui`.

## 5. Edge cases and security
- **Hostile images:**
  - decompression bombs and huge headers are rejected from the header (F005 L3) before decoding;
  - only PNG, JPEG and WebP are accepted; there's no SVG, so no script in images;
  - output is always freshly encoded PNG or JPEG, served with `nosniff` and `CSP: sandbox`, so a polyglot file can't run as a document.
- **Privacy:** EXIF, XMP and ICC are dropped, so GPS location and camera data never leave the server. The orientation is applied first, so nothing is lost visually.
- **Abuse and cost:**
  - `Limit::PostImage` (30/hour) bounds uploads;
  - the 8-pending cap and the 24-hour expiry bound disk use by people who never post (at most about 8 × 4 MiB per user, plus thumbnails);
  - the global image slots (2) bound CPU and memory: a busy server answers 503, refunds the token, and the composer shows Retry;
  - the F030 caps (`Limit::Post`, 25 per 24 hours) bound posted images to 100 per user per day.
- **Free hosting:** a pending image is public by URL until it expires or is posted. It can't be listed, it expires in 24 hours, and the cap applies.
- **Attaching someone else's upload:** the attach update requires `uploader_id = author`. A foreign, posted or expired id gets the same 422 as an unknown one, so ids can't be probed.
- **Races:**
  - two posts using one image: `BEGIN IMMEDIATE` serialises them, the second attach finds `post_id` set, and that post rolls back with a 422;
  - an upload expiring during a post: the attach compares `created_at` with the cutoff in the same statement;
  - the expiry sweep against an attach: the sweep's delete requires `post_id IS NULL` and removes files only when it deleted the row;
  - a post deleted during a feed read: unchanged (F030), and its image cells show `Image unavailable` if the files are already gone.
- **Deletes:** the rows cascade with the post, and files are removed right after commit. A crash in between leaves orphan files that the startup sweep removes. Cached copies expire within an hour (`max-age=3600`), and later requests get a `no-store` 404.
- **Alt text injection:** alt is plain text in React and an escaped attribute in previews (F041 `clean` and `escape`).
- **Older clients:** they ignore `images`. An image-only post shows as an empty post on them, which is acceptable for one release.
- **Older servers:** the new client sees `images` absent (no grid), and uploads get 404 `No such API endpoint`, shown on the tile.
- **Drafts:** they stay on the device, are keyed by user id, and are removed on logout. They hold no images or tokens.
- **Query plans:** every new statement names its index (`INDEXED BY`) or uses `CROSS JOIN` from `json_each`, and the plan test runs with statistics present.

## 6. Test expectations

### Backend (`tests/f038.rs`, plus unit tests in `src/screenshots.rs` and `src/routes/posts.rs`)
- **Unit, `screenshots.rs`:**
  - `fit_size`: 4096 × 1024 → 2048 × 512 at 2048, and nothing is upscaled;
  - `process_post_image`: a PNG of 3000 × 1500 → PNG 2048 × 1024 and a thumbnail of 960 × 480 (`_t` JPEG); a JPEG input → `jpg`;
  - a noisy PNG whose re-encode is over 4 MiB → `jpg`;
  - an EXIF orientation 6 JPEG (built in the test with an APP1 segment) of 200 × 100 → stored as 100 × 200;
  - the output contains no `Exif` APP1 or `eXIf`/`tEXt` chunk;
  - 63 px → the dimensions message;
  - the L3 budget case gives the budget message.
- **Unit, `posts.rs`:**
  - `validate_post_text`: `""` is ok with `allow_empty`, and the F030 cases are unchanged without it;
  - `validate_alt`: `None` → `""`, trimming, 400 ok / 401 → message, `\n`, `\t` and U+202E → `alt must be plain text`.
- **Upload:**
  - a PNG → 201 with `id`, `imageUrl` `/media/post-images/{id}.png`, `thumbUrl` `…_t.jpg`, `width`, `height`, and `expiresAt` = now + 24 h (± 5 s);
  - both files exist, and `GET` of each gives 200 with `cache-control: public, max-age=3600`, `x-content-type-options: nosniff` and `content-security-policy: sandbox`;
  - anonymous → 401; no `image` field → 422 `image file is required`; 2 MB + 1 byte → 413; a GIF → 422 `image must be a PNG, JPEG or WebP image`; undecodable → 422 `image could not be decoded`;
  - the ninth pending upload → 422 `You have 8 images waiting to be posted; post or remove some first`; after posting one image, an upload succeeds;
  - with a `ManualClock`, the 31st upload in an hour → 429; a 422 decode failure spends a token; a busy 503 (both slots held by the test) refunds it and sets `Retry-After: 5`.
- **Delete pending:** the uploader → 204 and the files are gone. Again → 404 `Image not found`. Another user → 404. A posted image → 404, and it stays in the post.
- **Posting:**
  - `{ body: "", images: [{ id }] }` → 201 with `body: ""` and one image with `alt: ""`; `{ body: "" }` → 422 `body must be 1–500 characters`;
  - four images with alts → `images` in request order with positions 0–3; five → 422 `A post can have at most 4 images`; a duplicate id → 422 `Each image can be added only once`;
  - alt of 401 code points → 422; alt `"a\nb"` → 422 `alt must be plain text`;
  - another user's pending id, a posted id, an unknown id, and a pending id backdated to 24 h + 1 s → 422 `Image 1 is no longer available; upload it again`, with the post not created and the 24-hour cap unaffected;
  - an error on the second image → `Image 2 is …`, and the first image is still pending;
  - images combined with a game attachment → both are returned.
- **Read:** `GET /api/posts/{id}`, `GET /api/users/{u}/posts`, `GET /api/feed` (`postCreated`), `GET /api/games/{id}/posts` and the profile `pinnedPost` all carry `images` in order. A post without images has `images: []`.
- **Delete and moderation:**
  - the author's delete, an admin's delete and the report action `delete` each remove the rows and all files;
  - a post report row has `targetImageUrl` = the first image's `thumbUrl` and `targetImageFullUrl` = its `imageUrl`; after the delete, both are null;
  - reporting an image-only post stores `targetPreview` `Image post`.
- **Sweeps:**
  - an upload deletes at most 20 expired pending images (create 25 backdated: 5 remain);
  - `sweep_stale_files` removes the remaining expired ones, a stray file without a row, and a `.x.tmp` file, and keeps posted and unexpired files.
- **Previews (`WEB_DIST` fixture as in `f041.rs`):**
  - a post with images → `og:image` `https://arcade.test/media/post-images/{id}.png`, `og:image:alt` = the alt, `summary_large_image`, also when it has a game attachment;
  - an empty alt → `og:image:alt` = `Post by Sam (@sam)`;
  - an image-only post → `D` `Sam shared an image.` or `Sam shared 3 images.`
- **Plan test `f038_query_plans_with_statistics`**, following `f041`:
  - **Data:** 5,000 users, 30,000 posts, 20,000 posted images (1–4 per post), 2,000 pending images (some expired), and 2,000 reports (some for posts).
  - **Setup:** `ANALYZE` with STAT4. For a connection opened before `ANALYZE` and one after, with real binds:
    - `PENDING_COUNT_SQL` and `PENDING_INSERT_SQL`'s subquery: `SEARCH post_images USING COVERING INDEX idx_post_images_pending (uploader_id=? AND created_at>?)`;
    - `EXPIRED_PENDING_SQL`: `SEARCH post_images USING INDEX idx_post_images_expiry (created_at<?)` (with a covering form also accepted), and no temp B-tree;
    - `ATTACH_IMAGE_SQL` and `DELETE_PENDING_SQL`: `sqlite_autoindex_post_images_1 (id=?)`;
    - `POST_IMAGES_FOR_SQL`: `pi` through `idx_post_images_post_pos (post_id=?)`;
    - `POST_IMAGE_IDS_SQL`: `idx_post_images_post_pos (post_id=?)`;
    - `POST_IMAGES_PREVIEW_SQL`: `idx_post_images_post_pos (post_id=?)` with no temp B-tree;
    - `REPORT_SELECT … WHERE r.id = ?`: `pi` through `idx_post_images_post_pos (post_id=? AND position=?)`.
  - **Every statement:** no `SCAN` of `post_images`.
  - **Regressions:** `user_posts_page_sql()` still uses `idx_posts_author_created` with no temp B-tree.
- **Cost test `f038_cost`** (`#[ignore]`):
  - **Scale:** the F036 scale (20,000 users, 300,000 posts), plus 60,000 posted images on 25,000 posts and 5,000 pending images.
  - **Measure:** the mean of 20 runs of a profile Posts page of 20 image posts, a feed page of 50 `postCreated` items, `GET /api/posts/{id}`, a cold post preview, and the admin report list (50 rows).
  - **Assert:** each is under 1 s. Report the numbers, and the extra time of the images query against the same page with `images` stubbed out.

### Frontend (vitest)
- **`posts.f038.test.ts`:**
  - `postImageLabel`: the four forms;
  - `postImageFallbackAlt`: one and several images;
  - `singleImageRatio`: 4000 × 1000 → 2, 1000 × 4000 → 0.8, 1600 × 900 → 1.777…;
  - `checkPostImageFile`: a GIF, a 2,097,153-byte PNG, and an empty `type` with `.JPG`;
  - `normalizeAltText` (`"a\r\nb"` → `"a b"`) and `validateAltText`;
  - `postImagesOf` drops invalid entries and caps at 4;
  - `canSubmitPost`.
- **`postDraft.test.ts`:**
  - write, read and clear;
  - invalid JSON, a wrong shape and `v: 2` are removed;
  - 31 days old → removed;
  - `localStorage` throwing on every call → read gives null and write doesn't throw;
  - the key is per user.
- **`PostImages.test.tsx`:**
  - the grids for 1–4 images (`data-count`; the single cell's inline `aspect-ratio`);
  - the cell labels and the `ALT` badge only with alt;
  - the lightbox: the `h2`, the alt or fallback, the caption, the arrows (keyboard and buttons, `aria-disabled` at the ends, none with one image), `Open image`, Escape, and focus back to the cell;
  - `onError` → `Image unavailable`.
- **`PostCard.f038.test.tsx`:** the order body → images → attachment; an empty body renders no `.pf-post__body`; `hideAttachment` still shows images.
- **`PostComposer.f038.test.tsx`** (mocked `uploadPostImage` with progress, fake timers):
  - picking 2 files creates 2 tiles; uploads run one at a time, with `Uploading… 50%`, then the thumbnail, and `Image 1 uploaded.` announced;
  - the type, size and fifth-file messages;
  - pasting an image file adds a tile, and pasting text only doesn't;
  - a failed upload shows the message and Retry; Post with a failed tile → `Remove or retry the images that didn't upload.`;
  - Post is disabled while uploading, and enabled with an empty body and one ready image;
  - the request body has `images: [{ id, alt }]` in order;
  - Remove calls `deletePostImage` and moves focus by the § 0.11 rule; unmount deletes ready tiles;
  - `Add images` is `aria-disabled` at 4.
- **`AltTextDialog.test.tsx`:** the title, the counter and over state, newlines turned into spaces, Enter saves, a tab → `POST_CHARS_MESSAGE`, an empty save removes the alt, and focus returns.
- **`AttachDialog.test.tsx`:**
  - the Games tab without a query shows `Your games` (published only) and `Your favorites` (no duplicates);
  - typing `kiln` waits 300 ms, calls `listGames({ q: "kiln", sort: "relevance", perPage: 10 })`, and aborts the previous request;
  - the no-match text, and the 503 text with Retry;
  - the Collections tab lists public collections only, with the private note, and its search calls `searchCollections`;
  - Attach sets the attachment, closes, focuses the textarea and removes `?attach`;
  - the current attachment's button shows `Attached`;
  - it opens on Collections when a collection is attached.
- **`PostComposer.drafts.test.tsx`:**
  - text is saved 500 ms after typing and removed when emptied;
  - restore on mount shows `Draft restored.`, and `Discard draft` clears it and focuses the textarea;
  - `?attach=` beats the draft's attachment;
  - a draft attachment that now 404s is dropped silently;
  - a successful post removes the draft;
  - logout removes it (`AuthProvider`).
- **`AdminPage.f038.test.tsx`:** a post report with `targetImageUrl` shows the thumbnail link with `alt="Reported post image"`.
- **`HelpPage.test.tsx`:** the two § 0.16 entries in order.
- **`ApiClient.f038.test.ts`:** `uploadPostImage` (POST multipart `image`) and `deletePostImage` (DELETE).

### Desktop
As listed in § 4 desktop-dev.

### Manual end to end
1. On `/u/mia/posts`, add three images (a phone photo taken in portrait, a PNG screenshot and a WebP). The tiles show progress. Describe one, then post with text. The card shows the three-image grid, the portrait photo is upright, and the described image has `ALT`.
2. Download the photo from `Open image`: it has no EXIF location.
3. Leo's feed shows the post. Open the lightbox with the keyboard, arrow through it, and press Escape: focus is back on the cell.
4. Paste a screenshot into the composer with no text and post it. Share its link in a card debugger: the card shows that image with the text `Mia shared an image.`
5. Open `Attach`, search `kiln`, attach Kiln Clash, type half a post, go to `/browse`, come back: the text and attachment are restored with `Draft restored.`. Log out and back in: the draft is gone.
6. Report the image post as Leo. The admin queue shows the image. Delete the post: the image URLs return 404.
7. At 375 px: tiles are 72 px, the tools row wraps, the picker is full width, and a single tall image is capped at 420 px.
8. On desktop, repeat steps 1 and 3 against a LAN server.

## Implementation notes (as shipped)
- **Backend:**
  - **Pending-count plan.** It reports `USING INDEX idx_post_images_pending`, not `COVERING INDEX`, because `post_id` is only in the partial index's WHERE clause. It is still a bounded index range, never a scan.
  - **Busy 503 on upload.** It refunds the `Limit::PostImage` token with the plain refund (the F005 screenshot and banner behaviour), not the review-15 once-per-second `refund_busy`.
  - **`posts_for`** dedupes post ids before loading images.
  - **Image-only previews.** The "{N} shared …" description applies when the cleaned body is empty and the post has at least one image.
  - **Cost.** Release build, 300,000 posts, 60,000 images:

    | Request | Time |
    |---|---|
    | Profile posts page | 0.74 ms |
    | Feed of 50 image posts | 4.3 ms |
    | Permalink | 0.25 ms |
    | Cold preview | 0.42 ms |
    | Admin reports list | 2.8 ms |
- **Frontend:**
  - **Drafts:**
    - They are keyed by user id: `webgame.posts.draft.{userId}`.
    - Saves are skipped once the session token is gone, so a composer that unmounts after logout never writes the draft back.
    - A draft is restored once per user, after `/auth/me` answers.
  - **Attach dialog:** the current attachment's button reads "Attached" and has the accessible name `Attached: {title}`.
  - **Image requests:** `images` sends `alt: ""` for an image with no description.
