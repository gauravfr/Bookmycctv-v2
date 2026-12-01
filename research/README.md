# Offline AI research

This directory contains non-production datasets, imported candidates, experiment outputs, and evaluation material. Production AI runtime code and active model manifests remain under `backend/services/ai-worker`.

Research assets are intentionally outside the AI-worker Docker build context. Training utilities resolve this directory from the repository root. Do not copy unreviewed candidate models into the production model directory; promotion requires the existing provenance, licensing, metrics, export, label, and checksum review.
