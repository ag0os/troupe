#!/bin/zsh
# condense.sh <backend> <jsonl> <title> : Markdown transcript, scratch path redacted.
b=$1; f=$2; title=$3; S=<scratch>
{
echo "# $title"; echo
if [ $b = claude ]; then
jq -r 'def red: gsub("<scratch>"; "<scratch>") | gsub("Cosmos\\.local"; "<host>"); def clip: red | if length > 700 then .[0:700] + "\n[...truncated]" else . end;
  if .type=="assistant" then (.message.content[] |
     if .type=="tool_use" then "**Tool call: \(.name)**\n\n```json\n\(.input|tostring|clip)\n```\n"
     elif .type=="text" then "**Assistant:**\n\n\(.text)\n" else empty end)
  elif .type=="user" then (.message.content[]? | select(.type=="tool_result") |
     "**Tool result\(if .is_error then " (error)" else "" end):**\n\n```\n\(.content | if type=="array" then map(.text//"")|join("") else tostring end | clip)\n```\n")
  elif .type=="result" then "---\n\nturns: \(.num_turns), cost: $\(.total_cost_usd|.*1000|round/1000), permission denials: \(.permission_denials|length)\n"
  else empty end' $f
else
jq -r 'def red: gsub("<scratch>"; "<scratch>") | gsub("Cosmos\\.local"; "<host>"); def clip: red | if length > 700 then .[0:700] + "\n[...truncated]" else . end;
  if .type=="item.completed" then (.item |
     if .type=="agent_message" then "**Assistant:**\n\n\(.text)\n"
     elif .type=="command_execution" then "**Command (exit \(.exit_code)):** `\(.command)`\n\n```\n\(.aggregated_output // "" | clip)\n```\n"
     elif .type=="file_change" then "**File change (apply_patch):** \(.changes|map("\(.kind) \(.path)")|join(", "))\n"
     elif .type=="error" then empty
     else "**\(.type):** \(tostring|clip)\n" end)
  elif .type=="turn.completed" then "---\n\nusage: \(.usage|tostring)\n"
  else empty end' $f
fi
} | sed "s#$S#<scratch>#g"
