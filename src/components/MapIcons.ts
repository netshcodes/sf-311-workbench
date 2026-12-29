import type * as maplibregl from "maplibre-gl";

export type IconKey =
  | "cleaning"
  | "parking"
  | "sewer"
  | "encampment"
  | "graffiti"
  | "roadwork"
  | "tree"
  | "streetlight"
  | "muni"
  | "noise"
  | "building"
  | "av"
  | "dispatched"
  | "default";

export function pickIconKey(category: string, triageStatus: string): IconKey {
  if (triageStatus === "DISPATCHED") return "dispatched";
  const cat = category.toLowerCase();
  if (cat.includes("sewer") || cat.includes("water quality")) return "sewer";
  if (cat.includes("cleaning") || cat.includes("litter")) return "cleaning";
  if (cat.includes("encampment")) return "encampment";
  if (cat.includes("autonomous vehicle")) return "av";
  if (cat.includes("parking") || cat.includes("blocked street"))
    return "parking";
  if (
    cat.includes("graffiti") ||
    cat.includes("damage property") ||
    cat.includes("illegal postings")
  )
    return "graffiti";
  if (cat.includes("sidewalk") || cat.includes("street defect"))
    return "roadwork";
  if (cat.includes("tree") || cat.includes("rpd general")) return "tree";
  if (cat.includes("streetlight")) return "streetlight";
  if (cat.includes("muni")) return "muni";
  if (cat.includes("noise")) return "noise";
  if (cat.includes("residential building")) return "building";
  return "default";
}

// Minimal 16x16 white stroke glyphs rendered inside a subtle circular badge
const GLYPHS: Record<IconKey, string> = {
  cleaning: '<path d="M5 6h6l-.6 7H5.6L5 6zm1.5-2h3l.5 1.5h-4L6.5 4z"/>',
  parking: '<path d="M6 12V4h3a2.2 2.2 0 0 1 0 4.4H6"/>',
  sewer: '<circle cx="8" cy="8" r="4"/><path d="M5.5 8h5M8 5.5v5"/>',
  encampment: '<path d="M3.5 12L8 4.5 12.5 12H3.5zm4.5-3.5V12"/>',
  graffiti: '<path d="M4.5 11.5l5-5 2 2-5 5H4.5v-2zm5.5-5.5l1-1 2 2-1 1"/>',
  roadwork: '<path d="M8 4l4.5 8h-9L8 4zm0 3v2.2m0 1.3h.01"/>',
  tree: '<path d="M8 3.5L4.8 9h6.4L8 3.5zM8 9v3.5"/>',
  streetlight: '<circle cx="8" cy="6.5" r="2.2"/><path d="M8 8.7V13M6 13h4"/>',
  muni: '<rect x="4.5" y="4" width="7" height="7" rx="1.2"/><path d="M4.5 8h7M6 11v1.5M10 11v1.5"/>',
  noise: '<path d="M4.5 7v2h2l3 2.5V4.5L6.5 7h-2zm7-1a3 3 0 0 1 0 4"/>',
  building: '<path d="M4.5 12.5V4.5h7v8m-5-6h1m2 0h1m-4 2.5h1m2 0h1"/>',
  av: '<rect x="4" y="7" width="8" height="4" rx="1"/><path d="M5.5 7l1-2h3l1 2M8 3.8v1.2"/>',
  dispatched:
    '<path d="M3.5 10.5V6h5.5v4.5M9 7.5h2.2l1.3 1.5v1.5H9"/><circle cx="5.8" cy="11.2" r="1.1"/><circle cx="10.8" cy="11.2" r="1.1"/>',
  default: '<circle cx="8" cy="8" r="2.2"/>',
};

function renderBadgeSvg(glyph: string, bg: string): string {
  return `
    <svg xmlns="http://www.w3.org/2000/svg" width="56" height="56" viewBox="0 0 28 28">
      <circle cx="14" cy="14" r="12" fill="${bg}" stroke="#ffffff" stroke-width="2"/>
      <g transform="translate(6, 6)" fill="none" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
        ${glyph}
      </g>
    </svg>
  `.trim();
}

const TONES = {
  normal: "#334155",
  breached: "#b91c1c",
  dispatched: "#0f2b5b",
  resolved: "#059669",
  conflict: "#d97706",
} as const;

export type ToneKey = keyof typeof TONES;

export function getIconImageId(icon: IconKey, tone: ToneKey): string {
  return `inc-${icon}-${tone}`;
}

export async function registerCivicIcons(map: maplibregl.Map): Promise<void> {
  const entries: Array<[string, string]> = [];

  (Object.keys(GLYPHS) as IconKey[]).forEach((icon) => {
    (Object.keys(TONES) as ToneKey[]).forEach((tone) => {
      const id = getIconImageId(icon, tone);
      if (!map.hasImage(id)) {
        entries.push([id, renderBadgeSvg(GLYPHS[icon], TONES[tone])]);
      }
    });
  });

  await Promise.all(
    entries.map(
      ([id, svg]) =>
        new Promise<void>((resolve) => {
          const img = new Image(56, 56);
          img.onload = () => {
            if (!map.hasImage(id)) {
              map.addImage(id, img, { pixelRatio: 2 });
            }
            resolve();
          };
          img.onerror = () => resolve();
          img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        }),
    ),
  );
}
