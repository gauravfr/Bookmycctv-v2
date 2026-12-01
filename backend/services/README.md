# Service boundaries

Production backend services live under this directory. `ai-worker` contains the production inference runtime and active models; `edge-gateway` contains edge enrollment and health functionality. Device-connector and media-gateway directories reserve explicit service boundaries without duplicating the API implementations.

Offline AI datasets, candidate models, imports, and experiment output live at the repository root under `research` and are excluded from production container build contexts.
