# Steam Toolkit

**Steam Toolkit** (`v2.11.13`) is a Firefox WebExtension (Manifest V3) that enhances Steam Badges, Gamecards, Followed Games, Profile Groups, Followed Curators, Community Market, Inventory, and Store App pages with trading/market orderbook intelligence, mass crafting, batch unfollowing, group & curator sorting/cleanup, batch selling, local `.ods` game library ownership tags, and aggregated deals/review metadata.

## Features

### 1. Steam Badges (`steamcommunity.com/id/*/badges*`, `/profiles/*/badges*`, `/my/badges*`)
Injects a collapsible **Steam Toolkit** bar at the top of your Badges page:
- **Multi-Page Aggregation**: Fetches all paginated badge pages (`?p=...`) to compute total games, crafted badges, and craft-ready sets (English and Spanish Steam UI).
- **Level & XP Calculator**: Uses Steam's 10-level XP bracket progression (`100 XP` per level for 1–10, `200 XP` for 11–20, etc.) to show current XP progress, projected level from ready badges, and an interactive **Target Level** planner with booster drop-rate bonus (`+20%` per 10 levels).
- **Booster Eligibility & Craftable Lists**: Queries `/my/ajaxgetboostereligibility/` and provides sortable dropdowns (Name, Level, Cards) with direct `/gamecards/<appId>/` links.
- **Sequential Mass Crafter**: Crafts all ready badges via `/ajaxcraftbadge/` (`1.5s` interval) with confirmation modal, live progress bar, per-game status log, reload button, and abort support.
- **ASF IPC & STM Bot Card Finder**: Optionally connects to local ArchiSteamFarm IPC (`http://127.0.0.1:1242`) and scans 1:1 normal card bots from `asf.justarchi.net/Api/Listing/Bots` (up to 5 inventory pages at `500` items/page, cached locally for `24h`), generating direct Steam trade offer links for missing cards.

### 2. Steam Gamecards (`steamcommunity.com/id/*/gamecards/*`, `/profiles/*/gamecards/*`, `/my/gamecards/*`)
Displays lowest active sell prices and listing counts (`price (available · listed)`) below every card in the set and the missing-cards list:
- **Orderbook-First Lookup**: Queries `/market/orderbook` with `/market/priceoverview/` and listing `itemordershistogram` fallbacks (`sell_order_summary`), prioritizing missing cards and deduplicating shared items.
- **Set Completion Totals**: Aggregates missing-card and full-set totals in a summary bar with persistent local TTL caching (`10m` complete, `5m` empty listings, `1m` partial) and a manual refresh button.

### 3. Steam Community Market (`steamcommunity.com/market*`)
Enhances active tables on `/market/`, `/market/activelistings`, and `/market/buyorders`:
- **Active Buy Orders (`bid` column & badge cards progress)**: Displays `Top: <price> (<qty at top> · <total buy orders>)` directly below your desired price via `/market/orderbook` (with `priceoverview` + `itemordershistogram` fallback), including items with zero active sell listings. For Steam item (`753`) buy orders linked to a game badge (such as Booster Packs and Trading Cards), also fetches `/my/gamecards/<appId>/` (including `?border=1` for foils, cached locally for `10m`) and displays your collected progress directly under the game title (e.g. `2/8 cards`) linked to your Gamecards page.
- **Active Sell Listings (`price` column)**: Displays `Low: <price> (<qty at lowest> · <total listed>)` directly below your ask price.
- **Status Highlighting & Persistent 10-Minute Cache**: Highlights outbid bids (`Top > your bid`) and undercut listings (`Low < your ask`) in amber vs competitive positions in green, with clickable listing links, diff/age tooltips (`Updated Xm ago`), React hydration/pagination/SPA route resilience, deduplicated viewport-first loading, `Rate limited ↻` retry per row, a compact status bar with manual `↻ Refresh`, and `browser.storage.local` caching (up to `1500` items, refreshed automatically when `>= 10m` old).

### 4. Steam Inventory Mass Seller (`steamcommunity.com/id/*/inventory*`, `/profiles/*/inventory*`, `/my/inventory*`)
Adds a toolbar (placed below the inventory pagination controls) and batch-selling modal directly on your Steam Inventory:
- **Range Selection & Fee Accuracy**: Supports **Quick Sell / Select Mode** (`Shift+Click` ranges), **Select Visible Marketable**, and integer-cent Steam + publisher fee math (`buyer pays ↔ seller receives`) across Steam wallet currencies.
- **Market Pricing & Safe Batch Listing**: Loads prices on demand via `/market/orderbook` and fallbacks (blocking confirmation until prices finish), supports sorting, **Match Market Price**, **Quick Undercut (-0.01)**, total gross/net previews, cross-context item keys (`appid_contextid_assetid`), and sequential listing via `/market/sellitem/` (`1.35s` delay) with HTTP `429` retry, consecutive-error circuit breaker, and cancel support.

### 5. Steam Store App Pages (`store.steampowered.com/app/*`)
Injects a single-row 7-block info bar above `#game_area_purchase`:
1. **`.ods` Library Checker**: Matches owned games across multi-platform `.ods` spreadsheets (local file upload or shared Google Drive / Google Sheets / OneDrive auto-synced every `6h`) and renders color-coded store tags (`Steam`, `Epic`, `GOG`, `Xbox`, etc.).
2. **Cards & Booster Pack Info**: Shows card counts and the Booster Pack's highest buy order plus buy order count at that price (and total buy orders in tooltip, with currency conversion when needed).
3. **ITAD Best Current Price & Historical Low**: Queries `api.augmentedsteam.com/prices/v2` to show clickable `Best:` and `Low:` prices with shop/discount/voucher/date tooltips.
4. **Fanatical Price & Discount**: Displays the Fanatical deal badge, discount `%`, clickable price, and CheapShark/Frankfurter FX fallback.
5. **ITAD Bundles**: Shows active bundle count or past bundle appearances (`N past` / `None`) with details in tooltip.
6. **HowLongToBeat Duration**: Shows Main Story duration (or Extras/Completionist fallback) from `api.augmentedsteam.com/app/{appId}/v2` (`6h` cache).
7. **OpenCritic Score**: Shows tier-colored numeric critic score linked directly to OpenCritic.

### 6. Steam Followed Games Bulk Unfollow (`steamcommunity.com/id/*/games*`, `/profiles/*/games*`, `/my/games*`, `*/followedgames*`)
Adds an **Unfollow all (N)** button next to the search bar on your own **Followed** (`?tab=followed`) games tab:
- Safely unfollows all followed games sequentially through Steam's virtualized list with a confirmation dialog (including a persistent **"Don't show this warning again"** option stored in `browser.storage.local` plus a **Reset warning** button when skipped), live progress counter, **Stop** button, and rate-limit/error skip guards.

### 7. Steam Profile Groups Sorter & Cleanup (`steamcommunity.com/id/*/groups*`, `/profiles/*/groups*`, `/my/groups*`)
Adds a toolbar below the Groups search bar along with per-group **Pin** controls on your own profile:
- **Date Tagging & Sorting**: Records an initial baseline of your current groups in `browser.storage.local` (`sbt_groups_state`) and stamps newly detected groups with their entry date (`DD/MM/YY`), allowing sorting by **Pinned first** (default), **ID (newest first)**, **ID (oldest first)**, or **Unpinned first**.
- **Protected Groups & Batch Leave**: Keeps your primary group (`#primaryGroupBreak`, badged `Favorite Group`) and manually **Pinned** groups protected, and adds **Leave unpinned (N)** with a preview confirmation modal (with a **"Don't show this warning again"** checkbox and **Reset warning** control), active search-filter awareness, **Stop** button, and sequential `/home_process` requests.

### 8. Steam Store Followed Curators (`store.steampowered.com/curators/mycurators*`)
Adds sorting, pinning, and batch unfollow tools above `#CuratorsRows` on the Store **Followed** curators tab:
- **Full-List Snapshot & Sorting**: Queries `/dynamicstore/userdata/` (`rgCurators`) once per load so unloaded below-the-fold curators are tracked without false date tags on scroll (`sbt_curators_state` in `browser.storage.local`), stamping newly followed curators with their entry date (`DD/MM/YY`) and sorting loaded cards globally across carousel chunks by **Pinned first** (default), **ID (newest first)**, **ID (oldest first)**, or **Unpinned first**.
- **Pin, Load All & Safe Unfollow**: Lets you **Pin** permanent curators, click **Load all** when more followed curators exist below the fold, and click **Unfollow unpinned (N)** with a preview confirmation modal (with a **"Don't show this warning again"** checkbox and **Reset warning** control) and sequential `/curators/ajaxfollow` (`follow=0`) calls.

## Installation (Firefox)

Requirements: **Firefox 140.0+** (or **Firefox for Android 142.0+**), as configured in [`manifest.json`](manifest.json).

- **Load prebuilt package**: Drag and drop `steamtoolkit.xpi` (or install from file in `about:addons`, where AMO signing rules apply depending on Firefox channel).
- **Load from source (Temporary Add-on)**: Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on...**, and select [`manifest.json`](manifest.json).
- **Package with `web-ext`**: Run `web-ext build` from the repository root.

## `.ods` Library Spreadsheet Layout

The zero-dependency parser in [`src/ods_parser.js`](src/ods_parser.js) reads `content.xml` using `DecompressionStream` and `DOMParser` across the following columns:

| Column | Platform(s) |
| :--- | :--- |
| **A** (index `0`) | Xbox |
| **E** (index `4`) | Steam |
| **I** (index `8`) | Epic Games |
| **L** (index `11`) | Section-headed: `Rockstar`, `Battle.net`, `Meta`, `EA`, `Ubisoft`, `Amazon` |
| **P** (index `15`) | Section-headed: `Indiegala` (default), `GOG` |

> **Cloud Sync Tip**: Share Google Drive / Google Sheets links as **Anyone with the link (Viewer)**; for OneDrive links blocked from direct download, use the **Embed** `src="..."` URL.

## Project Structure

```text
.
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
├── src/
│   ├── asf_stm.js            # ASF IPC config modal & STM bot card finder UI
│   ├── background.js         # Background service (ITAD, Fanatical, HLTB/OpenCritic, Drive/ODS, market/booster cache, ASF IPC)
│   ├── booster.js            # Booster pack drop rate bonus helpers
│   ├── calculator.js         # Steam XP & level bracket math
│   ├── content.js            # Badges page entry point
│   ├── crafter.js            # Sequential badge crafting controller
│   ├── curators_content.js   # Followed curators sorter, pin manager & bulk unfollower
│   ├── gamecards_content.js  # Trading card lowest sell price overlay on /gamecards/
│   ├── games_content.js      # Followed games bulk unfollow button next to search bar
│   ├── groups_content.js     # Profile groups sorter, pin manager & bulk leave toolbar
│   ├── inventory_bridge.js   # MAIN-world bridge for g_ActiveInventory / g_rgWalletInfo / g_sessionID
│   ├── inventory_content.js  # Inventory selection & mass sell orchestration
│   ├── inventory_fees.js     # Steam Community Market fee & currency math
│   ├── inventory_seller.js   # Orderbook-first market price fetcher & batch seller
│   ├── inventory_ui.js       # Inventory toolbar & mass-selling modal UI
│   ├── market_content.js     # Steam Market active sell listings & buy orders overlay
│   ├── ods_parser.js         # Zero-dependency ZIP/content.xml .ods parser & title normalizer
│   ├── parser.js             # Steam badge pages & booster eligibility DOM/HTML parser
│   ├── shared_utils.js       # Shared DOM, delay, currency, market lookup, tracked collection, and modal helpers
│   ├── store_content.js      # Steam Store single-row 7-block info panel
│   ├── styles.css            # Unified Steam-themed UI styles (sbt- prefix)
│   └── ui.js                 # Badges page panel UI & modals
├── LICENSE                   # MIT License
└── manifest.json             # WebExtension Manifest V3 configuration
```

## Privacy & Permissions

**Steam Toolkit** collects **zero telemetry or personal analytics** (`data_collection_permissions.required: ["none"]` in `manifest.json`). Extension settings, parsed `.ods` library data, ASF config, STM bot cache, and TTL-bounded market/store price caches stay locally in `browser.storage.local`. Internal `gecko.id` (`steambadgetools@agp96`) is preserved so existing settings and cached data carry over cleanly when upgrading from previous versions.

### Permissions & External Endpoints
- `storage`, `unlimitedStorage`: Stores local configuration, parsed `.ods` library map, STM bot cache, TTL-bounded market/store caches, and pinned group/curator state.
- `*://steamcommunity.com/*`, `*://store.steampowered.com/app/*`, `*://store.steampowered.com/curators/*`: Content scripts and active-session requests across badges, gamecards, market, inventory, followed games, groups, store apps, and followed curators.
- `https://api.augmentedsteam.com/*`, `https://www.cheapshark.com/*`, `https://api.frankfurter.app/*`: Retrieves ITAD deals/historical lows/bundles, Fanatical deals, HowLongToBeat durations, OpenCritic scores, and USD FX rates.
- `https://drive.google.com/*`, `https://drive.usercontent.google.com/*`, `https://docs.google.com/*`, `https://*.googleusercontent.com/*`, `https://*.onedrive.live.com/*`, `https://onedrive.live.com/*`, `https://*.1drv.com/*`, `https://*.1drv.ms/*`, `https://1drv.ms/*`, `https://*.sharepoint.com/*`, `https://api.onedrive.com/*`: Fetches user-configured `.ods` or exported Google Sheet library files.
- `https://asf.justarchi.net/*` & `http://127.0.0.1/*`, `http://localhost/*`: Retrieves the public ASF STM bot list and communicates with your optional local ASF IPC server.

## Regional Defaults

- Store and Gamecards lookups infer region/currency from Steam page metadata and wallet DOM when present, defaulting to `ES` / `EUR (€)`.
- Steam Community Market (`/market*`) infers wallet currency directly from visible row prices with `lang`/regional fallback (`ES` / `EUR (€)`).
- Inventory mass selling reads live currency and country directly from `g_rgWalletInfo` and `g_strCountryCode`.

## License

Released under the [MIT License](LICENSE).
