import type { Locale } from "@/lib/i18n";
import { localizedCatalog } from "@/lib/locale-packs";

const en = {
  home: "Home", address: "Home address", addHome: "Set home address",
  privateHome: "Only you can see this address.", removeHome: "Remove address",
  switcher: "Workspace", calendar: "Calendar", personal: "Personal",
};
const hk = {
  home: "屋企", address: "住址", addHome: "設定住址",
  privateHome: "只有你可以睇到呢個地址。", removeHome: "移除地址",
  switcher: "工作區", calendar: "日曆", personal: "個人",
};
const ja = {
  home: "自宅", address: "自宅の住所", addHome: "自宅の住所を設定",
  privateHome: "この住所は自分にしか表示されません。", removeHome: "住所を削除",
  switcher: "ワークスペース", calendar: "カレンダー", personal: "個人",
};
export function plannerMessages(locale: Locale) {
  return localizedCatalog(locale, "planner", { en, "zh-HK": hk, "ja-JP": ja });
}
