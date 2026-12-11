import {
  Keypair,
  Pubky,
  DirectSignupDeepLink,
  SigninGrantDeepLink,
  type Signer,
} from "@synonymdev/pubky";
import { open } from "node:fs/promises";
import { credentialName, systemVault, type CredentialVault } from "./credentials";
import { normalizeKey } from "./network";

export class LocalIdentity {
  constructor(
    private vault: CredentialVault = systemVault(`${credentialName()}.root`),
    private sdk = new Pubky(),
    private expected: () => string | null = () => null,
  ) {}
  private async keypair(): Promise<Keypair | null> {
    const value = await this.vault.get();
    if (!value) return null;
    const stored = JSON.parse(value);
    if (stored.version !== 1 || typeof stored.secret !== "string")
      throw new Error("Invalid local identity in OS secure storage");
    const bytes = new Uint8Array(Buffer.from(stored.secret, "base64"));
    try {
      if (bytes.length !== 32) throw new Error("Invalid local identity");
      const key = Keypair.fromSecret(bytes);
      if (
        stored.owner !== key.publicKey.z32() ||
        (this.expected() && stored.owner !== this.expected())
      ) {
        key.free();
        throw new Error(
          "Local identity does not match this profile. Use a separate local profile to switch identities.",
        );
      }
      return key;
    } finally {
      bytes.fill(0);
    }
  }
  async owner(): Promise<string | null> {
    const key = await this.keypair();
    try {
      return key?.publicKey.z32() ?? null;
    } finally {
      key?.free();
    }
  }
  private async persist(key: Keypair) {
    const bytes = key.secret();
    try {
      await this.vault.set(
        JSON.stringify({
          version: 1,
          owner: key.publicKey.z32(),
          secret: Buffer.from(bytes).toString("base64"),
        }),
      );
    } finally {
      bytes.fill(0);
    }
  }
  async register(invitation: string): Promise<string> {
    // An official direct_signup invitation contains provider + registration code.
    // Do not invent a free provider or bypass provider signup restrictions.
    const invite = DirectSignupDeepLink.parse(invitation);
    let key: Keypair | null = null;
    let signer: Signer | undefined;
    try {
      key = await this.keypair();
      if (!key) {
        if (this.expected())
          throw new Error(
            "This profile already uses an identity. Import its recovery file instead of replacing it.",
          );
        key = Keypair.random();
        await this.persist(key); // durable before signup
      }
      signer = this.sdk.signer(key);
      await signer.signup(invite.homeserver, invite.signupToken);
      return key.publicKey.z32();
    } finally {
      signer?.free();
      key?.free();
      invite.free();
    }
  }
  async importRecovery(filename: string, passphrase: string): Promise<string> {
    const file = await open(filename, "r");
    let bytes: Uint8Array;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size < 1 || stat.size > 1048576)
        throw new Error("Invalid recovery file size/type");
      bytes = new Uint8Array(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const result = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!result.bytesRead) throw new Error("Recovery file changed while reading");
        offset += result.bytesRead;
      }
    } finally {
      await file.close();
    }
    let key: Keypair | undefined;
    try {
      key = Keypair.fromRecoveryFile(bytes, passphrase);
      const owner = key.publicKey.z32();
      if (this.expected() && normalizeKey(this.expected()!) !== owner)
        throw new Error(
          "Recovery file belongs to a different identity. Your current identity was kept.",
        );
      const existing = await this.owner();
      if (existing && existing !== owner)
        throw new Error("A different local identity is already stored");
      await this.persist(key);
      return owner;
    } finally {
      bytes.fill(0);
      key?.free();
    }
  }
  async exportRecovery(filename: string, passphrase: string): Promise<void> {
    if (passphrase.length < 12)
      throw new Error("Use a recovery passphrase of at least 12 characters");
    const key = await this.keypair();
    if (!key) throw new Error("Import or create a local identity first");
    let bytes: Uint8Array | undefined;
    try {
      bytes = key.createRecoveryFile(passphrase);
      const file = await open(filename, "wx", 0o600);
      try {
        await file.writeFile(bytes);
      } finally {
        await file.close();
      }
    } finally {
      bytes?.fill(0);
      key.free();
    }
  }
  async approveRequest(url: string, capabilities: string, clientId: string): Promise<void> {
    const key = await this.keypair();
    if (!key) throw new Error("Import or create a local identity first");
    let request: SigninGrantDeepLink | undefined;
    let signer: Signer | undefined;
    try {
      request = SigninGrantDeepLink.parse(url);
      if (
        request.approvalFormat !== "signedApprovalV1" ||
        request.capabilities !== capabilities ||
        request.clientId !== clientId ||
        new URL(request.baseRelayUrl).protocol !== "https:"
      )
        throw new Error("App request differs from the reviewed request");
      if (request.expectedSigner && request.expectedSigner.z32() !== key.publicKey.z32())
        throw new Error("App requested a different identity");
      signer = this.sdk.signer(key);
      await signer.approveAuthWithCapabilities(url, capabilities);
    } finally {
      request?.free();
      signer?.free();
      key.free();
    }
  }
  async approveOwn(url: string, capabilities: string, expected?: string | null): Promise<boolean> {
    if (!expected) return false;
    const key = await this.keypair();
    if (!key) return false;
    let signer: Signer | undefined;
    let request: SigninGrantDeepLink | undefined;
    try {
      request = SigninGrantDeepLink.parse(url);
      if (
        request.clientId !== "gike" ||
        request.approvalFormat !== "signedApprovalV1" ||
        request.capabilities !== capabilities ||
        (expected && key.publicKey.z32() !== expected)
      )
        throw new Error("Local approval does not match this Gike action");
      signer = this.sdk.signer(key);
      await signer.approveAuthWithCapabilities(url, capabilities);
      return true;
    } finally {
      request?.free();
      signer?.free();
      key.free();
    }
  }
}
