"""Build the offline UI reference using the two application icon layers."""
import argparse
import base64
from pathlib import Path

SOURCE = Path(__file__).resolve().parent
OUTPUT = SOURCE.parent / "adaptive-ui.html"


def render():
    page = (SOURCE / "index.html").read_text(encoding="utf-8")
    css = (SOURCE / "preview.css").read_text(encoding="utf-8")
    script = (SOURCE / "preview.js").read_text(encoding="utf-8")
    for layer in ("background", "foreground"):
        path = f"../../../apps/harmony/AppScope/resources/base/media/{layer}.png"
        if script.count(path) != 1:
            raise ValueError(f"Missing or duplicate icon reference: {layer}")
        data = base64.b64encode((SOURCE / path).read_bytes()).decode("ascii")
        script = script.replace(path, "data:image/png;base64," + data)
    page = page.replace(" 'self'", "").replace("script-src;", "script-src 'unsafe-inline';")
    page = page.replace('<link rel="stylesheet" href="preview.css">', f"<style>\n{css}</style>")
    return page.replace('<script src="preview.js"></script>', f"<script>\n{script}</script>")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify the checked-in preview")
    args = parser.parse_args()
    content = render().encode("utf-8")
    if args.check:
        if not OUTPUT.exists() or OUTPUT.read_bytes() != content:
            raise SystemExit("FAIL: regenerate adaptive-ui.html using bundle.py")
        print("PASS: adaptive-ui.html")
    else:
        OUTPUT.write_bytes(content)
