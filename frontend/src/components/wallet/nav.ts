import { ArrowLeftRight, House, Package, PackagePlus, SearchCheck, ShieldCheck, ShoppingBag, Users } from "lucide-react";
import type { ViewMode } from "@/types/pharmatree";

export type NavKey = ViewMode | "verify";

export interface NavItem {
  key: NavKey;
  label: string;
  href: string;
  icon: typeof House;
}

const ITEMS: NavItem[] = [
  { key: "overview", label: "Overview", href: "/", icon: House },
  { key: "create", label: "Create batch", href: "/create", icon: PackagePlus },
  { key: "inventory", label: "Stock", href: "/inventory", icon: Package },
  { key: "transfers", label: "Transfers", href: "/transfers", icon: ArrowLeftRight },
  { key: "pos", label: "Sell", href: "/pos", icon: ShoppingBag },
  { key: "qa", label: "Quality", href: "/qa", icon: ShieldCheck },
  { key: "admin", label: "Roles", href: "/admin", icon: Users },
  { key: "verify", label: "Check a pack", href: "/verify", icon: SearchCheck },
];

/** Create and Quality appear only for wallets that can use them, or when already open. Roles is for the admin alone. */
export function navItems(active: NavKey, canCreate: boolean, showQa: boolean, isAdmin: boolean): NavItem[] {
  return ITEMS.filter(({ key }) => {
    if (key === "admin") return isAdmin;
    if (key === "create") return canCreate || active === key;
    if (key === "qa") return showQa || active === key;
    return true;
  });
}
