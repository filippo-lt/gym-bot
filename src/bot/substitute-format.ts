/** Telegram texts and buttons of the substitute offer. Pure: names and limitations come from the DB. */
import type { SubstituteOffer } from "../logging/types.js";
import { cb } from "./callbacks.js";
import { esc } from "./format.js";
import type { Message } from "./log-format.js";

export function offerCard(offer: SubstituteOffer): Message {
  const lines = [`Instead of <b>${esc(offer.from.name)}</b>, for today only. Tap one:`];
  for (const o of offer.options) lines.push(`• ${esc(o.name)}`);
  if (offer.limits.length > 0) {
    lines.push("", ...offer.limits.map((l) => `⚠️ You told me: ${esc(l)}`));
  }
  return {
    text: lines.join("\n"),
    keyboard: [
      ...offer.options.map((o) => [
        { text: o.name, data: cb.substitute(offer.from.id, o.id, offer.date) },
      ]),
      [{ text: "Cancel", data: cb.substituteCancel() }],
    ],
  };
}

/** What the model reads later, so "the second one" can be understood. */
export function offerMemory(offer: SubstituteOffer): string {
  const names = offer.options.map((o, i) => `${i + 1}. ${o.name}`).join(", ");
  return `Offered buttons to swap ${offer.from.name} for today only: ${names}. Nothing is saved yet.`;
}
