import { base58check, bech32, bech32m } from "@scure/base";
import { sha256 } from "@noble/hashes/sha2.js";
export function bitcoinMethod(address: string): string {
  if (!address || address.length > 90 || address.trim() !== address)
    throw new Error("Enter a checksummed Bitcoin address");
  try {
    if (/^(bc1|tb1|bcrt1)/i.test(address)) {
      let result;
      let version: number;
      try {
        result = bech32.decode(address as `${string}1${string}`);
        version = result.words[0]!;
        if (version !== 0) throw new Error("Wrong encoding");
      } catch {
        result = bech32m.decode(address as `${string}1${string}`);
        version = result.words[0]!;
        if (version !== 1) throw new Error("Unsupported witness version");
      }
      const length = bech32.fromWords(result.words.slice(1)).length;
      if (length !== (version === 0 ? 20 : 32)) throw new Error("Unsupported witness program");
      const network = ({ bc: "bitcoin", tb: "testnet", bcrt: "regtest" } as Record<string, string>)[
        result.prefix
      ];
      if (!network) throw new Error("Unknown network");
      return `btc-${network}-${version === 0 ? "p2wpkh" : "p2tr"}`;
    }
    const decoded = base58check(sha256).decode(address);
    const method = (
      {
        0: "btc-bitcoin-p2pkh",
        5: "btc-bitcoin-p2sh",
        111: "btc-testnet-p2pkh",
        196: "btc-testnet-p2sh",
      } as Record<number, string>
    )[decoded[0]!];
    if (decoded.length !== 21 || !method) throw new Error("Unsupported address");
    return method;
  } catch {
    throw new Error("Invalid or unsupported Bitcoin address; check its network and checksum");
  }
}
