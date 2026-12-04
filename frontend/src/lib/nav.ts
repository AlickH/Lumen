import { Activity, FileKey2, Gauge, Globe2, Network, ScrollText, Settings2, type LucideIcon } from 'lucide-react';

export interface NavItem {
  path: string;
  labelKey: string;
  descriptionKey: string;
  icon: LucideIcon;
  shortcut: string;
}

export const NAV_ITEMS: NavItem[] = [
  { path: '/', labelKey: 'nav.overview', descriptionKey: 'nav.overviewDesc', icon: Gauge, shortcut: 'o' },
  { path: '/ddns', labelKey: 'nav.ddns', descriptionKey: 'nav.ddnsDesc', icon: Globe2, shortcut: 'd' },
  { path: '/web', labelKey: 'nav.web', descriptionKey: 'nav.webDesc', icon: Network, shortcut: 'w' },
  { path: '/certificates', labelKey: 'nav.certificates', descriptionKey: 'nav.certificatesDesc', icon: FileKey2, shortcut: 'c' },
  { path: '/frp', labelKey: 'nav.frp', descriptionKey: 'nav.frpDesc', icon: Activity, shortcut: 'f' },
  { path: '/logs', labelKey: 'nav.logs', descriptionKey: 'nav.logsDesc', icon: ScrollText, shortcut: 'l' },
  { path: '/settings', labelKey: 'nav.settings', descriptionKey: 'nav.settingsDesc', icon: Settings2, shortcut: 's' },
];

export function pageMeta(pathname: string): NavItem {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return NAV_ITEMS.find((item) => item.path === normalized) ?? NAV_ITEMS[0];
}
