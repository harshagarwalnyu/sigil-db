# Sigil client design review

This review is based on the original React markup and stylesheet. The baseline `npm run build` passed. The build confirmed that the client compiled. The design observations below come from reading the source.

| Area | Current problem | Chosen fix |
| --- | --- | --- |
| Visual hierarchy | Page titles, section titles and cards have similar visual weight. The landing introduction has no dedicated surface or prominent action. | Give page titles more space and weight. Put the existing sample-proof action in the landing hero with the workflow beside it. Group role actions below. |
| Spacing and typography | Repeated one-off dimensions make related controls and surfaces feel uneven. Table text shrinks on phones. | Use a shared spacing scale, system fonts, clear heading sizes and a readable table size at every viewport. |
| Colour and WCAG AA contrast | Several controls reuse text or surface colours in ways that weaken contrast. The original dark focus blue against the blue primary fill measures about 1.4 to 1. | Define foreground and background pairs for status and controls. Use a theme-aware focus ring with a surface gap. Check normal text against 4.5 to 1 and meaningful control boundaries against 3 to 1. |
| Buttons | The stylesheet omits hover and active states for most button styles. Secondary links can miss the shared button geometry. | Share button geometry across buttons and links. Give primary, secondary and danger actions their own states and keep disabled labels legible. |
| Forms | Field styling is split across selectors, and some toolbars set widths that crowd narrow layouts. | Share control dimensions, borders, focus and invalid states. Let long fields shrink and stack filter labels on phones. |
| Tables | Headers scroll with the rows, and quantities use the same alignment as prose. Wide tables depend on a plain scroll wrapper. | Keep the semantic table and its keyboard-focusable scroll region. Pin headers within that region, add zebra and hover states and right-align quantity columns with tabular figures. |
| Status badges | Expired and revoked links share a neutral style. Some grade states and proof results lack distinct treatments. | Use labelled semantic pills for positive, pending, neutral and negative states. Give revoked links and missing grades their own visual treatments. |
| Empty, loading and error states | Empty and loading placeholders have limited structure. Error and status banners have cramped actions. | Use consistent empty panels and table/card skeletons. Align banner icons, text and actions and keep the live announcements and retry controls. |
| Header and navigation | The logo, route links and account controls compete in a single wrapping row. Active routes have a small underline. | Use a centered header, a distinct brand mark, clearly grouped account controls and an active route with both a background and underline. |
| 375px layout | Wide toolbars, long hashes and proof URLs can strain the layout. The longest role navigation can wrap unpredictably. | Stack forms, wrap long text, use a mobile navigation grid and contain horizontal scrolling inside tables. |
| Focus | The global focus ring exists, but the main target suppresses its outline and scroll regions need clearance for their outlines. | Use a consistent focus-visible ring, retain skip-link and route focus targets, and give table scroll regions a visible inset ring. |
| Dark mode | Dark values are repeated between the system and manual settings. Interactive and disabled surfaces have few dedicated colours. | Use a shared light/dark palette with the existing System, Light and Dark choices. Give controls and state surfaces their own theme-aware tokens. |
| Proof result | Revoked links and failed checks share a visual treatment, and the initial form has little separation from the page. | Place the result first. Give verified or matching, invalid, revoked and expired outcomes prominent labels and distinct styles. Keep the existing qualification for demo or unchecked signatures. |
| Content Security Policy | The instructor progress bar uses a generated inline width. | Render the existing percentage with a native progress element and style it in the shared stylesheet. |

## Verification

- `npm run typecheck` and `npm run build` passed after the changes.
- The 146 checked colour pairings across light and dark mode passed their contrast thresholds. The lowest checked text ratio was 5.15 to 1. The lowest checked focus or control-boundary ratio was 3.08 to 1. These checks cover the palette pairs and states sampled from the CSS.
- The browser could not start in the local sandbox. The responsive changes were reviewed in source and remain unverified in a rendered 375px viewport.

## Files changed

- `design-review.md`
- `client/src/styles.css`
- `client/src/App.tsx`
- `client/src/components/DataTable.tsx`
- `client/src/pages/Landing.tsx`
- `client/src/pages/Verify.tsx`
- `client/src/pages/InstructorGrades.tsx`
- `client/src/pages/InstructorHome.tsx`
- `client/src/pages/RegistrarHome.tsx`
- `client/src/pages/RegistrarLedger.tsx`
- `client/src/pages/RegistrarPublish.tsx`
- `client/src/pages/Registry.tsx`
- `client/src/pages/StudentHome.tsx`
- `client/src/pages/StudentProofs.tsx`
- `client/src/pages/StudentSections.tsx`

## Left for later

- Rendered browser checks at 375px and desktop widths, including keyboard navigation, proof states and sticky table headers.
- A review with representative university data and assistive technology.

## NYU theme

The client uses `"Helvetica Neue", Helvetica, Arial, system-ui, sans-serif` with a `1.55` body line height. The header pairs the Sigil name with a text-only course affiliation. The landing hero contains the demo sign-in actions, and the footer identifies Sigil as a course project.

### Color tokens

| Tokens | Light | Dark |
| --- | --- | --- |
| `--violet`, `--violet-deep`, `--violet-tint`, `--violet-accent` | `#57068c`, `#330662`, `#eee6f3`, `#8900e1` | Same base values |
| `--bg`, `--panel`, `--subtle` | `#ffffff`, `#ffffff`, `#faf7fc` | `#171020`, `#21162c`, `#291c36` |
| `--hover`, `--pressed` | `#f6f0f8`, `#eee6f3` | `#362343`, `#442c54` |
| `--text`, `--muted`, `--muted-on-tint` | `#1f1f1f`, `#6d6d6d`, `#5d565f` | `#f5eef9`, `#c7b8d3`, `#c7b8d3` |
| `--line`, `--control`, `--skeleton` | `#ddd3e3`, `#806c8a`, `#e7dceb` | `#493653`, `#a28ab0`, `#423050` |
| `--accent`, `--accent-hover` and `--accent-active`, `--on-accent` | `#57068c`, `#330662`, `#ffffff` | `#d5a3f4`, `#e3bcfa`, `#260d37` |
| `--link`, `--focus` on page surfaces | `#8900e1` for both | `#dcb0fa` for both |
| `--header-bg`, `--hero-bg`, `--hero-inset` | `#57068c`, `#57068c`, `#330662` | `#330662`, `#411268`, `#290e3e` |
| `--on-violet`, `--on-violet-error`, `--hero-muted`, `--violet-line` | `#ffffff`, `#ffccd5`, `#eee6f3`, `#ad86c6` | Same values |
| `--hero-action`, `--hero-action-hover`, `--hero-action-active`, `--hero-action-text` | `#ffffff`, `#eee6f3`, `#e0cce9`, `#330662` | Same values |
| `--disabled-text` / `--disabled-bg` | `#5d565f` / `#ece7ef` | `#c7b8d3` / `#392b46` |
| `--info` / `--info-bg` | `#57068c` / `#eee6f3` | `#d5a3f4` / `#362345` |
| `--ok` / `--ok-bg` for Valid and Sealed | `#176140` / `#e9f5ee` | `#91dfb3` / `#19372d` |
| `--warn` / `--warn-bg` for Expired and Missing | `#784900` / `#fff2d9` | `#ffcf82` / `#3b2b1b` |
| `--bad` / `--bad-bg` for Revoked and Invalid | `#a32640` / `#fbecef` | `#ffabb9` / `#432735` |
| `--danger`, `--danger-hover`, `--danger-active`, `--on-danger` | `#aa253b`, `#8d1e31`, `#721828`, `#ffffff` | `#ffacb7`, `#ffc0c8`, `#f18d9d`, `#38141e` |

### WCAG AA contrast

Relative-luminance calculations checked 142 color pairings across light and dark modes. Text met 4.5:1 and sampled focus rings and control boundaries met 3:1. The table shows the measured ratio or range for each group. The header and hero use white focus rings against violet. Secondary text on `#eee6f3` uses `#5d565f` because `#6d6d6d` measures 4.25:1 on that tint.

| Pairing | Light | Dark |
| --- | --- | --- |
| Body on the page, panels and table rows | 14.71–16.48:1 | 12.50–16.33:1 |
| Secondary text on the page, panels and table rows | 4.62–5.17:1 | 7.59–9.92:1 |
| Body on violet and status tints | 13.54–14.88:1 | 11.37–12.46:1 |
| Secondary text on the footer and demo tint | 5.82:1 | 7.57:1 |
| Secondary text on green, amber and red verdict tints | 6.19–6.40:1 | 6.90–7.25:1 |
| Links on the page, panels, table rows and tints | 5.47–6.66:1 | 7.16–10.28:1 |
| White text and focus rings on the header, hero and demo panel | 11.60–15.63:1 | 13.90–17.12:1 |
| Header error text | 8.20:1 | 11.06:1 |
| Hero supporting text | 9.53:1 | 11.41:1 |
| Primary button text across default, hover and pressed states | 11.60–15.63:1 | 8.68–10.74:1 |
| Secondary button text and borders across states | 9.53–11.60:1 | 5.98–8.53:1 |
| Hero button text and borders across states | 10.41–15.63:1 | 10.41–15.63:1 |
| Filled danger button text across states | 6.91–11.19:1 | 7.02–10.59:1 |
| Outlined danger button text and borders across states | 6.31–7.22:1 | 7.45–9.69:1 |
| Disabled control text | 5.82:1 | 6.98:1 |
| Green, amber and red status text on their tints | 6.65, 6.89, 6.31:1 | 8.25, 9.37, 7.45:1 |
| Green and red text on page and panel surfaces | 7.22–7.45:1 | 9.69–11.85:1 |
| Violet info text on its tint | 9.53:1 | 6.99:1 |
| Focus rings on page surfaces and tints | 5.47–6.66:1 | 6.71–10.28:1 |
| Form and demo panel borders against adjacent surfaces | 3.87–5.21:1 | 4.58–6.01:1 |

`npm run typecheck` and `npm run build` passed. Rendered layout and keyboard checks remain unverified because the local sandbox denied startup for Chromium and Edge.

### Files changed

- `client/src/styles.css`
- `client/src/App.tsx`
- `client/src/pages/Landing.tsx`
- `client/src/pages/InstructorGrades.tsx`
- `design-review.md`
