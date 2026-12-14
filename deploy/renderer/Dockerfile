# Server-side browser (ADR-0095): chromedp/headless-shell with fallback fonts.
# The plain image carries almost no fonts, so symbols (⏮), emoji (🖼) and
# fullwidth or CJK characters (＋, 漢) were boxes in pictures and PDFs.
# Published as ghcr.io/<owner>/phoedox-renderer:<Chrome version>
# (.github/workflows/renderer.yml); the tag follows the version below.
ARG CHROME=159.0.8154.13
FROM chromedp/headless-shell:${CHROME}
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      fontconfig fonts-dejavu-core fonts-liberation2 \
      fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji \
 && fc-cache -f \
 && rm -rf /var/lib/apt/lists/*
