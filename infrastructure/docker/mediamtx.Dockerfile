FROM busybox:1.36.1-musl AS health-probe

FROM bluenviron/mediamtx:1.21.2
COPY --from=health-probe /bin/busybox /bin/busybox
