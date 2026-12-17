# DSH theme test fixtures

These files are copies of the native DeepSeek Harness client theme tokens
(`dsh-client-ui-theme` 0.3.0-rc.3) and are used only by `tests/verify-client.mjs`
to render the Token Lens client in isolation, with DSH-equivalent colors and
fonts. They are not loaded by the plugin at runtime; the installed plugin
inherits the host's theme tokens directly.
