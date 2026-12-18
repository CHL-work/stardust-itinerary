import type { Locale } from "@/lib/i18n";
import { localizedCatalog } from "@/lib/locale-packs";

const en = {
  ask: "Ask your AI",
  placeholder: "Add a dentist appointment tomorrow at 3 pm…",
  free: "Free providers may keep your messages. They don’t receive your calendar.",
  own: "Uses your key and nearby plans. Review changes before saving.",
  apply: "Save changes",
  applied: "Saved to your planner",
  dismissed: "Dismissed",
  stale: "This plan changed. Check it before asking again.",
  limit: "AI limit reached. Try again later.",
};
const zh: typeof en = {
  ask: "問 AI",
  placeholder: "聽日下午三點加個牙醫預約…",
  free: "免費供應商可能保留你的訊息，但不會收到你的日曆。",
  own: "使用你的金鑰和附近日期的安排。儲存前請確認變更。",
  apply: "儲存變更",
  applied: "已儲存至個人日程",
  dismissed: "已略過",
  stale: "安排已有變更，請先確認再發問。",
  limit: "已達 AI 使用上限，請稍後再試。",
};
const ja: typeof en = {
  ask: "AI に相談",
  placeholder: "明日の午後3時に歯医者の予約を追加して…",
  free: "無料サービスにメッセージが保存される場合があります。カレンダーは送信しません。",
  own: "自分のキーと前後の予定を使います。保存前に変更を確認してください。",
  apply: "変更を保存",
  applied: "個人の予定に保存しました",
  dismissed: "見送りました",
  stale: "予定が変わりました。確認してからもう一度質問してください。",
  limit: "AI の利用上限に達しました。後でもう一度お試しください。",
};

export function assistantMessages(locale: Locale) {
  return localizedCatalog(locale, "plannerAi", { en, "zh-HK": zh, "ja-JP": ja });
}
