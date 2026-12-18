# Demo server assets

`showcase-flythrough-theme.ogg` is the soundtrack of the Showcase presentation
flythrough (sheet G-028), served at `/media/showcase-flythrough-theme.ogg` by
`npm run demo`. It is synthetic: eight sine-tone chords (C, Am, F, G, twice)
generated with FFmpeg's `aevalsrc`, cross-faded, with a light echo, encoded as
45 s of mono Opus at 24 kb/s. It contains no recorded or third-party audio and
is licensed Apache-2.0 with the rest of this package.
