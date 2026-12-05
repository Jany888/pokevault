# Shopping cart

Open **Shopping cart** from Home or the cart icon in the top bar on every page.
The collection/binder/deck navigation no longer repeats a cart tab. **Add to cart**
appears on catalogue search results, official Collections, Binders/Decks, Graded
Collection cards, and card detail dialogs. **Add cards** in the cart also lets
guests browse the enabled public catalogue without logging in.

Choose the exact printing/language and confirmed variant, quantity (1–99), and
**RAW (ungraded)** or grading company, grade, and distinction. Matching lines
combine quantities. Each cart supports up to 200 different lines. Edit a line to
change its condition or variant. Official catalogue cards are supported; private
custom cards and custom variants are not published through cart links.

Use **Available here** next to the compact requested quantity control while
checking a shop's stock. Pressing it marks one copy found; pressing again clears
the mark. Lines requesting multiple copies also have a **Found X of Y** quantity
control, from zero to the requested count. For example, a line requesting two
copies can have only one found. Available market/buy totals and **Buy > Available
here only** count just that found copy. **Still needed here** includes partially
found lines as well as unmarked lines. Decreasing the requested quantity clamps
the found count; increasing it does not automatically mark new copies found.
Bulk **Mark available here** marks all requested copies of selected lines.
This is separate from collection ownership.
Marks are stored only in this browser's local storage for this cart, including
for administrators. They survive reloads on that browser and are independent of
other devices, the permanent admin cart, and other shared cart links. Reopening
the same shared link on this browser keeps its marks. Clearing browser storage
clears them; when storage is blocked, marks last only while the view is open.
Legacy all-or-nothing marks remain readable and are converted to exact counts.
Neither these counts nor the old marks are saved in admin carts or QR snapshots.
Search matches card names, sets, numbers, variants, languages, and grading
details. Unit prices, whole-cart totals, and available-card totals use cached
TCGCollector quotes for RAW cards and PriceCharting quotes for graded cards,
with the administrator's currency/fallback settings. EUR is
shown alongside other currencies. Missing quotes remain unknown and are excluded
from estimates; lower-grade estimates retain their existing indicator.

## Cart-only buy prices

Edit **Buy / card** directly on each cart card. Enter a price **per copy**, choose
the input currency, then press Enter or leave the price editor to save. The input
offers the configured display currency, EUR, and any original currency already
saved on that line. Blank uses the selected market percentage; zero is a valid free-card price.
Decimal points and commas are accepted, with up to four decimal places.

Each card shows **Market / card** and **Buy / card** in a full-width price panel,
keeping amounts readable in compact grids and on phones. Market and buy prices
both use the administrator's selected display currency with EUR alongside it
when another currency is selected. The original entered amount/currency is
preserved when that display setting changes. Hover/focus shows the conversion
details. These prices are informational: they never update catalogue prices,
graded guides, manual card prices, ownership or collection purchase costs.

The cart separately shows market estimates and **Your buy total**, including
**Available here** subtotals. Buy totals combine entered prices with percentage
estimates for blank prices. Missing prices and failed conversions show a notice.
An unavailable conversion is never shown as a zero purchase cost.

Buy prices follow the cart's normal session/account storage and are included in
shared snapshots and QR links. Device-local availability marks stay separate.
Clearing the buy-price field removes it from that line. Adding the same card
again combines quantities: an explicitly entered buy price applies to all
copies on that line; leaving it blank keeps the existing buy price.

## Buy at a percentage of market value

The **Buy at percentage** selector is always visible beside **Your buy total**.
Choose **70, 75, 80, 85, 90, 95 or 100%** (default 100%). It applies to cards
without an entered price, using the precise combined market value and rounding
once at the end with any entered-price overrides, separately for the
selected currency and EUR. It does not sum individually rounded percentage
prices. For example, three €0.01 cards at 70% total €0.02.

The buy summary also shows a subtotal for cards marked **Available here**.
Entered buy prices override the percentage for those copies. Missing market
quotes need an entered price before recording a purchase. The percentage is saved with the guest session
or permanent admin cart and included in shared snapshots/QR links. Old carts
and links default to 100%; opening an admin's shared-cart dialog keeps the
permanent cart's percentage intact. Empty cart resets it to 100%.

Administrators can use **Scan cards** from the cart or Card Search. Review a
matched printing in Scan Queue and select **Add to cart** to choose its variant,
RAW/graded condition, quantity and optional buy price. This leaves ownership
and the scan's review state unchanged. See [scanner setup](scanner-providers.md).

## Purchase history (administrator only)

**Buy** opens a confirmation with the cards to record (**All cards** or
**Available here only**) and the buy total. Nothing is recorded before
**Confirm purchase**. The app waits for pending inline edits and checks that
the confirmed total has not changed. Retrying the same confirmation cannot
create a second purchase. The cart is kept; ownership, Binders, Decks and
catalogue prices are not changed.

**History** opens private purchases, newest first, with pagination. Expand a
purchase to edit its unit buy prices directly, including zero, or adjust card
quantities. Totals and card counts are recalculated from the saved unit values;
these edits do not change the current cart or catalogue.

**Delete card** removes a line after confirmation. If it is the last card, the
confirmation explains that the purchase entry will also be removed. The trash
button beside a purchase removes the whole entry after its own confirmation.
Stale deletions are rejected if another window changed the purchase while you
were confirming it. Deleted entries are excluded from history and pagination.
Market prices and card details are snapshots from purchase time. Price edits
remain available even when the original printing becomes unavailable.
Original purchase currency is retained; quotes use the current display
currency with EUR alongside it. No payment is processed.

History uses existing Settings records (`shopping_purchase:<admin ID>:<request ID>`),
with no schema migration. Full database backups include it. History and its
editing endpoints require admin login and are never included in shared cart links.
Deletion removes card/price details and retains only a minimal request receipt
so a delayed retry of the original Buy request cannot recreate a deleted entry.

## Guest and administrator carts

- A guest has **one cart per browser-tab session**, stored in `sessionStorage`.
  It survives page reloads. Closing that session ends its ordinary lifetime,
  subject to the browser's session-restoration behavior. **Empty cart** clears it
  after a single confirmation. The guest cart is not saved as an admin cart.
- The administrator has **one permanent account cart**, stored in the database.
  It survives login/logout, application restarts, and full SQLite backup/restore.
  Updates use revisions and retry against the latest cart, preserving changes
  made from other windows. Failed loading never silently replaces the saved cart.
- Opening a valid shared cart as a **guest replaces** that session's cart. It
  does not merge. An invalid or expired link leaves the existing cart untouched.
- Opening a shared cart while **logged in opens a separate dialog**. The saved
  administrator cart changes only if **Add all to my cart** is pressed. This
  merges the snapshot's quantities and exact RAW/graded conditions, then opens
  the saved cart. Existing lines, entered buy prices and the saved buy percentage
  are preserved; new lines retain the snapshot's buy prices and currencies.
  Availability selections in that dialog belong
  only to this browser and shared link; no shared snapshot or saved cart is edited.

  The add operation validates every card and the final cart limits before saving;
  an unavailable card or overflow leaves the cart unchanged. Snapshot availability
  marks are never imported, and existing found-copy counts stay on this device.

Cart actions do not mark cards owned, add cards to Collections, or alter any
Binder, Deck, or Graded Collection. There is no purchase/import action.

## Links and downloadable QR codes

Select **Share / download QR** to create a short public link to a snapshot of the
current cart, including quantities, RAW/graded choices and cart-only buy prices. Device-local
availability marks are not included, so recipients make their own selections.
Anyone with its link or QR code can open it. The link carries a random capability
token and contains no login credentials. Cart contents are read-only on the
server; recipients work in their own session or isolated dialog.

**Download QR code (PNG)** saves a 1024-pixel QR code. Changes after sharing need
a new link/code. Guest-created links expire after **seven days**; admin-created
links have **no automatic expiry**. Guest snapshots are removed in bounded expiry
sweeps by the existing background queue maintenance. Expired links return 404.

## Storage and compatibility

No schema migration or database reset is needed. Existing `settings` rows store
`shopping_cart_admin:<user ID>` for the permanent cart, random
`shopping_cart_share:<token>` snapshot records, and expiry index entries for guest
snapshots. A full SQLite backup carries permanent carts and share links together.
Uploaded card/variant images continue to use their existing storage and URLs.

Existing databases and older cart links remain compatible. Older shared/server
availability flags are ignored by the UI; no schema migration is needed.

Public cart endpoints expose enabled official catalogue data and estimates only.
They cannot read another administrator's cart, change inventory, or write card
metadata. Share creation is limited to ten requests per minute per client IP.
