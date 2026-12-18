# Pony Cash prelaunch concept
Serve this folder with any static web server, for example `python3 -m http.server 8000 --directory site` from the repository root. This site is independent of the planned payment backend and deliberately contains no account, wallet, payment, analytics, or contact integration. The receipt is fictional, and the pony is original SVG.

The repository's Vercel configuration builds this static site into `dist/`.
It publishes only the landing HTML, styles, and illustration; it does not start the local Node server or route requests to the backend.

Vercel also runs the independent `GET /api/health` liveness function under `api/`. It does not check the local backend, wallets, networks, or providers. The static development server does not serve this function.
