import crypto from 'crypto';
import bcrypt from 'bcryptjs';

/**
 * Verifies a plaintext password against:
 * - ASP.NET Core Identity V3 PBKDF2 hashes (prefix 0x01)
 * - ASP.NET Core Identity V2 PBKDF2 hashes (prefix 0x00)
 * - bcrypt hashes ($2a$, $2b$, $2y$)
 */
export function verifyPassword(plainPassword: string, storedHash: string): boolean {
  if (!plainPassword || !storedHash) return false;

  if (storedHash.startsWith('$2a$') || storedHash.startsWith('$2b$') || storedHash.startsWith('$2y$')) {
    return bcrypt.compareSync(plainPassword, storedHash);
  }

  try {
    const decoded = Buffer.from(storedHash, 'base64');
    if (decoded.length === 0) return false;

    const version = decoded[0];

    // ASP.NET Core Identity PasswordHasher V3
    if (version === 0x01 && decoded.length >= 13) {
      const prf = decoded.readUInt32BE(1);
      const iterCount = decoded.readUInt32BE(5);
      const saltLength = decoded.readUInt32BE(9);

      if (saltLength < 8 || 13 + saltLength >= decoded.length) {
        return false;
      }

      const salt = decoded.subarray(13, 13 + saltLength);
      const expectedSubkey = decoded.subarray(13 + saltLength);

      const digest = prf === 0 ? 'sha1' : prf === 1 ? 'sha256' : prf === 2 ? 'sha512' : null;
      if (!digest) return false;

      const actualSubkey = crypto.pbkdf2Sync(
        plainPassword,
        salt,
        iterCount,
        expectedSubkey.length,
        digest
      );

      return (
        actualSubkey.length === expectedSubkey.length &&
        crypto.timingSafeEqual(actualSubkey, expectedSubkey)
      );
    }

    // ASP.NET Core Identity PasswordHasher V2
    if (version === 0x00 && decoded.length === 49) {
      const salt = decoded.subarray(1, 17);
      const expectedSubkey = decoded.subarray(17, 49);
      const actualSubkey = crypto.pbkdf2Sync(plainPassword, salt, 1000, 32, 'sha1');
      return crypto.timingSafeEqual(actualSubkey, expectedSubkey);
    }
  } catch {
    return false;
  }

  return false;
}

/**
 * Hashes a password in ASP.NET Core Identity V3 format (PBKDF2-HMAC-SHA512, 100,000 iterations)
 * so new and updated accounts remain compatible with both Node.js and ASP.NET Core.
 */
export function hashPassword(plainPassword: string): string {
  const iterCount = 100000;
  const saltLength = 16;
  const subkeyLength = 32;
  const salt = crypto.randomBytes(saltLength);
  const subkey = crypto.pbkdf2Sync(plainPassword, salt, iterCount, subkeyLength, 'sha512');

  const output = Buffer.alloc(13 + saltLength + subkeyLength);
  output[0] = 0x01; // V3 marker
  output.writeUInt32BE(2, 1); // PRF = HMACSHA512
  output.writeUInt32BE(iterCount, 5);
  output.writeUInt32BE(saltLength, 9);
  salt.copy(output, 13);
  subkey.copy(output, 13 + saltLength);

  return output.toString('base64');
}
