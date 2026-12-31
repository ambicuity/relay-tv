// Reads one product from the App Store receipt inside the app: a signed PKCS #7 envelope (DER) around a list of
// attributes {type, version, value}. Purchases are attributes of type 17, themselves such lists. A refunded
// purchase stays in the list, with the date Apple took it back.
'use strict';
const IN_APP = 17, PRODUCT_ID = 1702, CANCELLED_AT = 1712;
const SEQUENCE = 0x30, OCTETS = 0x04;

/** The values one after another in `bytes`: [{ tag, body }]. Throws when the bytes are not DER. */
function items(bytes) {
  const out = []; let at = 0;
  while (at < bytes.length) {
    const tag = bytes[at]; let size = bytes[at + 1], start = at + 2;
    if (size > 0x80) { const n = size & 0x7f; if (n > 4) throw new Error('receipt: length'); size = bytes.readUIntBE(start, n); start += n; } else if (size === 0x80) throw new Error('receipt: not DER');
    if (!(start + size <= bytes.length)) throw new Error('receipt: cut short');
    out.push({ tag, body: bytes.subarray(start, start + size) }); at = start + size;
  }
  return out;
}
const child = (bytes, index) => { const found = items(bytes)[index]; if (!found) throw new Error('receipt: structure'); return found.body; };
/** The attributes of a list as [type, value]. */
function attributes(set) {
  return items(set).filter((x) => x.tag === SEQUENCE).map((x) => { const [type, , value] = items(x.body); return [type.body.readUIntBE(0, Math.min(type.body.length, 6)), value.body]; });
}
const text = (value) => { const [inner] = items(value); return inner ? inner.body.toString('utf8') : ''; };
/** 'owned', 'none', or the time (ms) of the refund when every purchase of the product was taken back. */
function readPurchase(receipt, product) {
  // ContentInfo → [0] → SignedData → its content (third item) → [0] → the signed octets → the list.
  const signed = child(child(child(receipt, 0), 1), 0), content = child(child(signed, 2), 1), [octets] = items(content);
  if (!octets || octets.tag !== OCTETS) throw new Error('receipt: content');
  let refundedAt = 0;
  for (const [type, value] of attributes(child(octets.body, 0))) {
    if (type !== IN_APP) continue;
    const fields = new Map(attributes(child(value, 0))); if (!fields.has(PRODUCT_ID) || text(fields.get(PRODUCT_ID)) !== product) continue;
    const cancelled = fields.has(CANCELLED_AT) ? Date.parse(text(fields.get(CANCELLED_AT))) : NaN;
    if (Number.isNaN(cancelled)) return 'owned';
    refundedAt = Math.max(refundedAt, cancelled);
  }
  return refundedAt || 'none';
}
module.exports = { readPurchase };
