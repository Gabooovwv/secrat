# Secrat releases and GitHub Pages

When preparing a Secrat release or refreshing the project website, apply the `secrat-pages` skill if available. Before the release commit, review the English copy in `docs/index.html` against the implemented changes. Update the version heading in `ROADMAP.md` and run `npm run pages:refresh` from the root with the examples' dependencies installed. The command renders the dashboard with synthetic data, updates the release label and tests the page on desktop and mobile.

Include the reviewed site files in the release. After an authorized push to `main`, verify the deployed assets with `npm run pages:check -- --live`. Keep local-only requests local.
