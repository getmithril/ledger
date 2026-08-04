import { fail } from "../lib/errors";
import { CH } from "./ch";
import type { JurisdictionPack } from "./types";
import { US } from "./us";

export * from "./types";

const PACKS: Record<string, JurisdictionPack> = { US, CH };

export function listJurisdictions(): JurisdictionPack[] {
  return Object.values(PACKS);
}

export function getJurisdiction(code: string | undefined): JurisdictionPack {
  const key = (code ?? "").toUpperCase();
  const pack = PACKS[key];
  if (!pack) {
    fail("unsupported_jurisdiction", `No jurisdiction pack for "${code}".`, {
      field: "jurisdiction",
      hint: `Supported jurisdictions: ${Object.keys(PACKS).join(", ")}. Call GET /v1/jurisdictions for details on each.`,
      details: { supported: Object.keys(PACKS) },
    });
  }
  return pack;
}

export function isSupportedJurisdiction(code: string): boolean {
  return code.toUpperCase() in PACKS;
}
