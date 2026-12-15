# Publishing

Publishing sends the same kind of message again and again, for example an
announcement or a project update, without opening the message builder each time.

## What a template is

A publishing template keeps a message and a list of variables. The message is
built with the normal builder: an embed or a Components V2 message. Instead of
fixed text, a template can use placeholders:

```text
## {title}

{description}

-# {footer}
```

A variable has a label, a type (`text`, `paragraph` or `url`), an optional
required flag and a maximum length. The key comes from the label:
"Release Notes" becomes `{release_notes}`. A template can define five variables,
because a Discord modal holds five fields. A server can keep ten templates.

A template also keeps:

- the channel it sends to,
- up to three optional ping roles.

## Standard variables

Beside its own variables, a template can use built-in tokens. The bot fills them
when it sends, so they work in the dashboard and in the team channel. They work
in the message text, in embed titles, descriptions, authors, footers and fields,
and in component text.

| Token | Becomes |
| --- | --- |
| `{server.name}` | Name of the server |
| `{server.member_count}` | Member count, for example `1,234` |
| `{channel.name}` | Name of the target channel |
| `{channel.mention}` | Mention of the target channel |
| `{author.mention}` | Mention of the person who published |
| `{author.name}` | Display name of that person |
| `{author.username}` | Username of that person |
| `{timestamp.full}` | Send time, date and clock in the reader's own timezone |
| `{timestamp.date}` | Send date |
| `{timestamp.time}` | Send clock |
| `{timestamp.relative}` | Send time as `in 2 minutes` or `3 hours ago` |
| `{version.fable}` | Running Fable version |
| `{version.zepp}` | Version of the connected Zepp bot |

A token without a value keeps its braces, so the author sees what did not fill
in. `{version.zepp}` needs a connected Zepp bot: the dashboard passes its
version with the post, because Fable cannot read it.

The template editor and the publish page list every token below the preview,
with an example: the server name, the member count, the selected channel, the
name of the author and the connected bot versions. The four time rows show a
sample date in English. Discord draws `<t:…>` stamps in the language and
timezone of each reader, so the server date format of the General settings does
not change them.

## Default color

A template keeps a default color. Open the template and set **Default container
and embed color**; the color picker starts at the accent of the dashboard.

- Every container added in Discord gets this color.
- An embed without a color uses it too.
- A container keeps its own color: change it in the dashboard, or pick the
  container in the layout editor and press **Set color**. An empty field brings
  back the default of the template.

The color is stored as `#rrggbb` in the `color` column of `publishing_templates`.

## Canvas images

A Components V2 template can hold a canvas image. In the editor open **+ Add →
Canvas image**, pick one of the server's canvas templates, and the builder adds a
media gallery with a small preview of that canvas. The block stays tied to the
template: it stores the canvas id, not the finished picture.

The publish form then asks for the text of the canvas, one field per variable
text element (the element name is the label). The bot draws the full-size PNG
with these values when it sends, so the browser only collects the values. This
also works for the team channel, where no browser runs.

A text element in the canvas editor has a **Use as variable** switch. It is on
by default. Switch it off to keep the typed text on every image: the create
dialog and the publish form no longer ask for it, and the bot draws the saved
text as it is. A fixed text has no name field; the element list shows its text
instead.

A picture element has the same switch, but it is off by default, so every
picture already saved stays fixed. When it is on, the create dialog asks for a
picture and the uploaded image is only the placeholder. The publish form still
uses the placeholder, because it collects text only.

Drag a corner or an edge of a selected picture to resize it on the banner. Hold
Ctrl while dragging a handle to keep its proportions. The **Keep proportions**
switch in the inspector does the same for the width and height fields.

Drag a row in the element list to change the drawing order. A line shows where
the row lands, and the last row draws on top, so a text dropped above a picture
sits behind it. A group moves as one block.

### Text of a canvas in a template

A canvas block keeps its own text. In the template editor, **Canvas text** lists
one field per text element of the canvas, with the field name of the element.
The values stay with the block, so two templates can put different words on the
same banner.

- An empty field keeps the text of the canvas.
- The publish form still asks for the text of the canvas. A value typed there
  wins over the stored text. The form starts with the text the template saved,
  not with the default text of the canvas.
- In the publish page the canvas text has its own card, apart from the values.
  The message builder never asks for it a second time.
- A deleted canvas still stops the send with a clear error.

The bot draws with `@napi-rs/canvas` and the font files in `bot/assets/fonts`.
`lib/canvas/draw.js` mirrors `apps/fable/src/pages/canvas/canvasRender.ts`; keep
the two in step. A drawn PNG must stay under 8 MB.

## Sending from the dashboard

Open Content → Publishing, pick a template and press **Publish**. The post opens
on its own page, built like the template editor:

1. **Channel and ping roles**: both start with the values of the template. The
   channel can change for this post, and up to three other roles can join. A
   switch decides whether the post pings them.
2. **Values**: one field per variable, in its own card.
3. **Canvas text**: one field per text element of each canvas, in a second card
   below the values. An empty field keeps the text of the canvas.
4. **Edit message**: the button under the cards opens the message builder of
   the template. Text, images, files, links and buttons can change; that edit
   belongs to this post and the saved template stays as it is. A value typed
   above also reaches the builder: an untouched builder starts again from the
   values, and an edited builder swaps the old value text for the new one.
5. **Preview**: the message on the right always shows the post, with every
   canvas drawn again after each change. The page waits for the banner fonts,
   so the picture uses the same font as the post. **Send message** posts it.

After the send, the toast says **Message sent** and opens the new message when
it is pressed. Messages sent from Content → Messages show the same toast.

The dashboard calls
`POST /api/guilds/:guildId/publishing/templates/:templateId/send`. The body holds
`values`, `ping`, `pingRoleIds`, `channelId` and `canvasValues`. Without an
edited layout the bot fills the template, so the browser never sends a finished
message. An edited layout travels as `part` in the body; the bot uses it instead
of the stored part and still fills the placeholders, the pings and the default
color.

## Sending from the team channel

The template settings can name one team channel. The bot posts one panel message
there that lists every template and offers a dropdown.

1. Pick a template. A modal asks for the variables.
2. The bot posts a preview in the team channel with the filled message.
3. The preview shows the message, then one edit box for the whole post. It holds
   the heading **Edit this post** with one dropdown (**Add content**, **Add
   button**, and for Components V2 also **Add container**, **Add media** and
   **Add file**), and the buttons **Send**, **Ping role**, **Edit layout**
   (Components V2 only),
   **Edit canvas** (only when the template holds a canvas) and **Cancel**. The box
   has no accent color and no action of its own; the bot never sends it. The
   dropdown clears after a pick, so the same block type can be picked again.
4. **Send** posts the final message to the template's channel. The preview then
   turns into a green note with the link. **Cancel** turns into a red note. In
   both cases the bot deletes every message it posted in that channel ten seconds
   later and keeps the panel. Messages of other users stay.

Every entry of the panel shows the target channel, the number of variables and
whether the template holds a canvas.

### When a preview expires

A preview belongs to one run and lives in the memory of the bot for 30 minutes.
When that time is over, the bot deletes the preview message, so a dead run never
stays in the channel.

A draft does not survive a restart. On login the bot looks at the last 100
messages of every team channel and deletes the previews the old run left there.
The panel and the messages of members stay. A press on a button of a dead
preview answers **That preview has expired. Pick the template again.** and removes
the message it came from.

The dropdown of the panel writes the channel name of a template, for example
`Sends to #announcements`. A channel Fable cannot read shows
`Sends to the saved channel` instead of an id.

## Editing blocks in Discord

A Components V2 preview can be edited block by block, without the dashboard.
**Edit layout** opens a private message with two things:

- a PNG the bot draws: one card per block in message order, with the number, the
  type, a short text, the buttons and the nesting of a container. A button
  beside a text shows on the right of its card, the way Discord shows it,
- a dropdown with the same numbers, for example `1 · Text` or `2.1 · Text`.

Pick a block and the editor offers **Edit text**, **Move up**, **Move down** and
**Delete**. **Done** closes the editor. Every change edits the preview message at
once, so the channel always shows the current message.

A button that sits beside a text is its own entry, for example `1b · Button`.
**Move up** and **Move down** move it to the previous or next text block, so it
can change its text. A text that already has a button trades place, so no button
is lost. **Remove button** takes it off.

**Add content**, **Add container**, **Add media** and **Add file** ask where the
new block goes: **End of the message**, **Top of the message**, or **Inside
container 1**. The form of a container offers the two message places only,
because a container cannot go inside another container.

## Editing a canvas in Discord

A post that holds a canvas can also get its text in the team channel, so the
dashboard is not needed for a message. **Edit canvas** opens a form with one
field per text element of the canvas; the element name is the label. A post with
more than one canvas asks which one to change first.

- An empty field keeps the text of the canvas.
- The change belongs to this one post; the canvas template stays as it is.
- The preview message is drawn again at once, with the new picture.
- A Discord modal holds five fields, so a canvas with more text elements keeps
  the rest as the canvas draws them.

## Media by link or by upload

**Add media** takes either path, or both:

- **Image URLs, one per line** for pictures that already live online, or
- **Or upload images** for up to ten files from the computer.

One gallery holds at most ten images. An uploaded image must be smaller than
8 MB and must be a picture. The bot downloads every upload and sends it as a
real attachment, so the message does not depend on a link that may expire.

## Embed images by link, upload or canvas

A classic embed takes its image and its thumbnail from one of three sources:
a link, an uploaded picture (up to 8 MB) or a canvas template. The `+` button
next to the field opens both choices. An upload wins over a link.

The dashboard sends the upload as a data URL inside `embed.imageUpload` or
`embed.thumbnailUpload`. The bot attaches the file and points the embed at
`attachment://<name>`, so the picture travels with the message.

## Layout map

`lib/publishing/layoutCanvas.js` draws the map with `@napi-rs/canvas` and the
font files of the bot, so it also works where no browser runs. `layout.js` keeps
the block tree, gives every block its id and moves, inserts and removes blocks.

The buttons of the template itself keep their label, style and emoji in the
preview, but they run no action there. A press answers a short note. Only the
sent message runs the Button Actions.

The bot edits the panel after every pick, so the dropdown returns to its
placeholder and the same template can be picked again.

Only the server owner, a member with Manage Server or Administrator, and the
roles of the `/setup` settings may use the panel. Every press checks this again,
and the pending values live on the bot, not in the interaction.

## Limits

- Five variables per template; a Discord modal cannot show more.
- A separator is a component, not text, so it cannot be inserted inside a
  variable. Add a separator block in the template instead.
- A Components V2 message holds 10 top-level blocks; a container holds 10 blocks.
- A container cannot be nested inside another container. An empty container is
  removed together with its last block.
- The layout editor lists 25 blocks; a longer message shows only the first ones.
- Media is added as image URLs. A canvas block is drawn by the bot instead.
- A deleted canvas template stops the send with a clear error; pick another canvas
  or remove the block.
- An added file must be smaller than 8 MB.
- A button added "beside the text" uses the last text block of the template. Use
  the layout editor to move the row afterwards.
- The ping becomes a text block `<@&role>` in front of a Components V2 message
  or the start of the plain text; Components V2 has no `content` field.

## Data and retention

Templates live in `publishing_templates`, the team channel in `guild_publishing`.
Both are deleted with the other server data 30 days after Fable left the server.
