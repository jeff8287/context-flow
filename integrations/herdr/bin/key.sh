#!/bin/sh
# Asks for BizRouter's usage key and keeps it in the login keychain. security asks for it itself, without showing it,
# so the key never stands on a command line, in a process list or in this plugin's log.
service="context-flow-bizrouter"
printf 'BizRouter 사용량 조회 키(sk-br-usage-v1-…)를 붙여 넣고 Enter를 누르세요. 두 번 묻습니다.\n'
printf '키체인 항목 이름: %s\n\n' "$service"
if security add-generic-password -U -s "$service" -a usage -l "Context Flow BizRouter usage key" -w; then
  case "$(security find-generic-password -s "$service" -a usage -w 2>/dev/null)" in
    sk-br-usage-v1-*) printf '\n저장했습니다. 잔액: %s\n' "$(sh "$(dirname "$0")/run.sh" balance.mjs)" ;;
    *) printf '\n사용량 조회 전용 키(sk-br-usage-v1-)가 아닙니다. 다시 넣어 주세요.\n' ;;
  esac
else
  printf '\n저장하지 못했습니다.\n'
fi
printf '\nEnter를 누르면 닫힙니다.'
read -r _
