# glacier-futures beside Icemelt

Status: proposal, 2026-12-10. Andy asked for it: "plan this out as an accompaniment to the ice melt game and strategize". Recommendations here are Claude's until Andy accepts them; the decisions waiting on him are listed at the end.

## Two projects, two jobs

| | glacier-futures | Icemelt 2040 |
|---|---|---|
| What it is | An open-source viewer of OGGM's projection for one glacier | A game set on glaciers in 2040 and later |
| Licence | MIT, public repository | Private |
| Voice | Plain data voice: scenario, model count, range, citations | Brand direction B, with A as its data voice (brand.md §2) |
| May invent | Nothing. Every number traces to OGGM and matches its published runs | Craft, characters, the hub TV, authored finishes, labelled as fiction |
| Audience | Teachers, journalists, people who live near a glacier, glaciologists, social feeds | Players |
| Success | It is cited, embedded and shared, and nobody can fault its numbers | People play it |

The split protects both. The game can be playful because the open viewer carries the evidence, and the viewer can stay strictly factual because the game carries the story. Each points to the other once and plainly: the game's Ice Atlas credits glacier-futures as the source of its melt years, and glacier-futures links to the game with the one-line studio mark in its footer, never as an advert.

## Why it is worth doing

- **It is the missing piece.** The modelling is open (OGGM, PyGEM, IGM). OGGM's own 3D tools (oggm-3dviz, glacier3dviz) are Python and make images and videos. FAU's GlacierDashboard is a served Python app for Alpine glaciers. No browser-only viewer was found that plays any OGGM glacier's projection with a year slider and scenario switch and ships its own check against the published runs (searched 2026-12-10).
- **Its credibility is checkable.** `pipeline/check.py` reproduces OGGM's published per-glacier projection within 0.3 points for Mendenhall. That check is the project's main claim, so it belongs on the page, not only in the README.
- **It is cheap to keep.** A glacier is a 2 MB static bundle; hosting is GitHub Pages. The pipeline runs in about 20 minutes per glacier on a laptop.
- **It makes Icemelt's science legible without slowing the game down.** Players who ask "is this real?" get a link to a page that answers it in full.

## One pipeline, not two

Icemelt's `scripts/atlas/oggm-mendenhall.py` and `bake-melt-mendenhall.py` and glacier-futures' `pipeline/` do the same OGGM runs. Two copies will drift: the 1961–1990 bias-period bug already had to be fixed in one place and ported to the other.

Recommendation: glacier-futures becomes the upstream. Icemelt keeps only a thin adapter that reads a glacier-futures bundle (or its `data/<rgi>/runs/`) and resamples it onto the game's 20 m terrain. Icemelt's own OGGM scripts are retired once the adapter reproduces its current `melt-mendenhall.bin`.

## Phases

1. **Publish** (Mendenhall only). Public repository, GitHub Pages, the check result shown on the page, a CITATION.cff. Pushed outside 10am–3pm PT on weekdays.
2. **Famous glaciers.** About ten glaciers people already know, each baked and checked: candidates Mendenhall, Aletsch, Rhône, Mer de Glace, Pasterze, Athabasca, Grinnell, Franz Josef, Perito Moreno, and one tropical (Kilimanjaro's or the Andes'). Each one is chosen only after `check.py` finds its published runs. A gallery page lists them.
3. **Clips.** Port Icemelt's `melt-clip` script: one command makes the vertical 13-second clip for any glacier (Low above, High below, whole-glacier share, projection label). Clips are made into `output/`, never committed. This is the social piece: "your glacier in 2100", with the viewer link in the post.
4. **Embed.** An `embed.html` sized for an iframe, with the credits in a compact footer, so a newsroom or a course page can drop in its local glacier.
5. **Icemelt reads glacier-futures.** The adapter above; Icemelt's Ice Atlas credits glacier-futures.
6. **Request a glacier.** An issue template takes an RGI id; a GitHub Action runs the pipeline, bakes it, runs `check.py`, and opens a pull request only if the check passes. Growth comes from people asking for their own glacier, and every addition passes the same check.
7. **Tell OGGM.** Once phases 1–2 are public, offer it to the OGGM community through its own channels (oggm.org lists them) as a browser companion to oggm-3dviz. Ask, do not imply endorsement; the footer never says "official".

## Risks and how the plan answers them

- **The map overstates precision.** `distribute_2d` spreads a flowline model by elevation; it is not 2D ice flow. The page says so, and the headline number is the whole-glacier volume, which is what OGGM models directly.
- **A median map is not any one future.** Stated on the page; the range of the models is always shown beside the median.
- **Citation and licence slips.** Every credit DOI is resolved before a bake ships (this already caught a dead Zenodo DOI). OGGM's data and the Copernicus DEM carry attribution terms; the bundle credits travel with the data.
- **Implied endorsement.** No OGGM or institutional logos; "uses OGGM", never "by OGGM".
- **The game link reads as marketing.** One footer line, the studio mark only, and it can be removed without touching anything else.
- **A CDN outage breaks the page.** three.js loads from jsdelivr; vendoring one pinned file is a fallback if that becomes a problem.

## Decisions for Andy

1. The name: `glacier-futures` (working name).
2. When to publish, and under which account (`andyed/glacier-futures` is assumed).
3. The famous-glacier list.
4. Whether the footer links to Icemelt at all before the game is public.
5. Whether to contact OGGM, and when.
