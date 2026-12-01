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
