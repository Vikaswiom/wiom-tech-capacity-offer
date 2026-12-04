#!/bin/sh
# Builds the claude.ai artifact copy: index.html = flow simulator, csp.html = the CSP page.
set -e
cd "$(dirname "$0")"; rm -rf artifact; mkdir artifact
cp index.html artifact/csp.html; cp data.json artifact/data.json
sed -e "s#'index.html?rec='#'csp.html?rec='#" -e 's#href="index.html?case=tracking"#href="csp.html?case=tracking"#' flow.html > artifact/index.html
sed -e 's#src="index.html?case=#src="csp.html?case=#g' -e 's#Each frame is index.html?case=…#Each frame is csp.html?case=… · <a href="index.html">← flow simulator</a>#' gallery.html > artifact/gallery.html
grep -c "csp.html" artifact/index.html artifact/gallery.html
