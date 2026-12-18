Output docs/demo.gif

Set Shell "bash"
Set FontSize 16
Set Width 1000
Set Height 540
Set Padding 20
Set Theme "TokyoNight"
Set TypingSpeed 45ms

Type "# 1. Convert a Claude CLI snippet into Antigravity JSON"
Enter
Sleep 600ms
Type 'node bin/agy-mcp-setup.mjs convert "claude mcp add demo -e API_KEY=YOUR_KEY -- npx -y @modelcontextprotocol/server-everything"'
Enter
Sleep 2.5s

Type "# 2. Check & auto-fix bare command paths before restarting your IDE"
Enter
Sleep 600ms
Type "node bin/agy-mcp-setup.mjs check --fix"
Enter
Sleep 3s
