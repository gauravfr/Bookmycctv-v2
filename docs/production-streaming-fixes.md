# Production HLS Redirect Fix

Caddy must preserve the /hls/ prefix in MediaMTX camera redirects.

handle_path /hls/* {
    reverse_proxy 127.0.0.1:8888 {
        header_down Location "^/(camera-.*)$" "/hls/$1"
    }
}

Media authentication must be mounted before broad JWT middleware.

RTSP TCP is currently enabled for successful playback testing.
