# Getting started

MutinyBIM is a free, open-source building model you open in a browser. This
page walks through the hosted app: making an account, your list of models,
opening one in the editor, sharing it, and your settings.

The hosted app is at `https://app.mutinybim.com`. Anyone running their own
copy uses their own address; everything below works the same there.

## Make an account or log in

On the home page, press **Create a free account** or **Log in**.

To make an account, fill in:

- **Your name.** People editing with you see it.
- **Email.**
- **Password.** At least 8 characters.

Tick the box to agree to the Terms of use and the Privacy notice, then press
**Create account**.

Some servers also offer a sign-in provider. If yours does, its button
("Log in with …") sits above the email form, and you can use it instead of a
password. If a server has closed sign-ups, the sign-up page says
"Sign-ups are closed for now" and you can only log in to an existing account.

### If you forget your password

The app sends no email. **Forgot your password?** on the log-in page lists
the two ways back in:

- If you linked a sign-in provider to your account, log in with it, then set
  a new password under **Settings → Password**. No old password is needed for
  ten minutes after that sign-in.
- Otherwise, ask whoever runs the server for a reset link. It works once,
  for one hour. Setting a new password with it signs you out everywhere else.

## My models

After you log in you land on **My models**. The bar at the top of every
signed-in page has **My models**, **Meet**, **Approvals** and **Connect an
assistant**. Under your name, at the right, are **Settings**, the theme
(**Light**, **Dark**, **Auto**) and **Log out**. On a phone or a small
window, a person icon stands in for your name.

<!-- screenshot: My models page with a drawing of each model -->

Each model shows a drawing of its building, its name and when it last changed.
A drawing appears a little after a model is made or changed. Until the first one
is ready, the sheet says "No drawing yet".

- **Models** you own have **Share** and a **⋯** menu.
- **Models shared with you** are in the same list, with whose they are, and
  "view only" when you can't edit them. Use **Share** to invite others. Only the
  owner can rename or delete the model.
- **Invitations and ownership offers** come first, each with **Accept** and
  **Decline**.
- **Templates** are models you start other models from.

Type in **Find** to show only the models whose name or owner matches. Find needs
JavaScript; the rest of the page works without it. The line under the models
says how many you have and how many a free account can keep.

### Make a model

Press **New model**, pick a start, type a name and press **Create**:

- **Blank** has one level and no sheets.
- **Sample building** is one to look around in before you draw anything.
- Each of **your templates**, once you have made one.

**What's in it** lists the levels and sheets a start comes with. When you reach
the most models a free account can keep, **New model** says so. Delete one to
make another.

### Make a template

A template is a model you start other models from. Set up its title block,
text styles, tag styles, view templates and sheets once, and every model made
from it starts with them.

Under **Templates**, press **New template**, type a name and pick what to
make it from:

- **A blank model** gives you an empty template to set up from scratch.
- **One of your models** copies either its drawing setup without the building
  (sheets, title blocks, views, details, types and styles) or everything in it.
  The drawing setup leaves out the project's own facts, revisions, and placed
  pictures and PDFs.
  The original model isn't changed.

Open the template and edit it like any other model. Later changes to it don't
reach models already made from it. A template counts toward the models a free
account can keep, and only you can start from it. To use one, press **Start a
model** beside it.

A new sheet starts with the title block the model's other sheets use most.
**Edit title block** and **New sheet** list every title block in the model
under **In this model**.

### Rename or delete a model

Both are in the **⋯** menu beside the model.

- **Rename** opens a small box with the current name. Change it and press
  **Save**.
- **Delete** opens a warning in the menu, with **Yes, delete** under it. People editing the model are disconnected and lose
  access, and it can't be undone from here.

## Open a model

Press the model's drawing or its name. The model opens in the editor, on the
plan view.

The slim bar above the editor has:

- **← My models**, the way back to your list.
- The model's name, and whose it is when it was shared with you.
- A **View only** badge when the owner shared it with you to view. Edits are
  refused.
- The theme switch.
- **Ask AI** (below).
- **Connect an assistant**, which opens the page for connecting your own
  assistant app.

The theme you pick is kept in your account, so My models and the editor
match.

For what is inside the editor, see [A tour of the editor](editor-tour.md).

## Share a model

On **My models**, press **Share** beside a model you own or one shared
with you, including through a team. Under **Invite someone**, enter **Their
email**, choose **Edit** or **View only**, and press **Invite**. Confirm
your own email in **Settings** first.

- Owners and editors can invite people to edit or view the model.
- Viewers can invite other viewers.
- Anyone who accepts can invite others under the same rules.

<!-- screenshot: Share page with Owner and personal shares, Invitations and Invite someone -->

The owner can also review and manage access.

- **Owner and personal shares.** You, marked **Owner**, and each person who
  accepted. Change what someone can do with the drop-down (**View only** or
  **Can edit**) and press **Change**. **Remove** ends their personal share.
  Access they have through a team stays.
- **Invitations.** The ones still waiting for an answer. **Cancel** stops one,
  and its link no longer works.
- **Who can open this model.** Owners can see personal shares, the invitations
  behind them and each organization grant by role and date, and can remove a
  personal share directly from the card. Team grants remain read-only here and
  are managed on **Organizations**; organization names and members are left
  out. This card also shows how many stored files people with access can
  download, up to 20 recent personal share grants, role changes and removals
  newest first, and the latest answer for up to 20 addresses you invited.

Nothing is shared until they accept. If the server sends email, it emails them
the invitation. If not, the page shows a link once, for you to send them. They
accept it on their My models page, signed in to an account on the same server
whose confirmed address is the one you invited. The model then shows there
with the owner's name under it. Invitations last 7 days and require the sender
to still have the access they offered when the recipient accepts. Removing
a sender's access leaves accepted shares in place. Only the owner can change
or remove those shares.

## Settings

**Settings**, in the menu under your name, has three cards.

### Your account

Your email, and your **Name**. Change the name and press **Save name**.

If the server offers sign-in providers, **Ways to log in** lists each one as
**Linked** or **Not linked**, with **Link it** to link one.

### Password

Type your **Current password** and a **New password** (at least 8
characters), then press **Change password**. Changing it signs you out on
every other device.

If you only ever signed in through a linked provider, this card says so and
the button reads **Set password**, so you can also log in with your email.

### Your AI

The app pays for no AI. To use the **Ask AI** button in the editor, paste a
key from your own AI provider here.

1. Pick a **Provider**: Anthropic (Claude), OpenAI (ChatGPT models), xAI
   (Grok), or another provider with an OpenAI-style address. For the last
   one, also fill in its **Address** (it ends in `/v1`).
2. Leave **Model** blank for the provider's usual one, or type a model name.
3. Paste your **API key**.
4. Press **Save in this browser**. **Test the key** checks it.
   **Forget the key** removes it.

The key is kept only in this browser. It is never sent to the server, never
saved in your account and never in the server's logs. Your browser sends
your questions straight to your provider, and the provider bills you.
Because the key lives in the browser, you add it again on each computer or
browser you use.

## Ask AI

In the editor, press **Ask AI** in the bar above the model. A panel opens.

<!-- screenshot: the Ask AI panel open over the editor -->

- With no key saved in this browser, the panel tells you to add one in
  **Settings → Your AI**, or to connect your assistant app instead.
- With a key, type a question and press **Ask** (or Ctrl+Enter, or
  Cmd+Enter on a Mac). **Stop** cancels a question that is still waiting.
  **Close** or Esc closes the panel.

Ask AI sees a summary of the model (how many elements of each kind, the
levels and the number of connections), not the drawing. It answers
questions; it does not change the model. To let an assistant read and
change the model, connect it: see
[Connect Claude or another assistant](connect-claude.md).

## Next

- [A tour of the editor](editor-tour.md)
- [Connect Claude or another assistant](connect-claude.md)
