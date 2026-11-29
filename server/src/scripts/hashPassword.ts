// Usage: npm run hash-password -- <password>
// Prints a bcrypt hash to put in APP_USER.password_hash. Never store plain passwords.
import bcrypt from "bcryptjs";

const password = process.argv[2];
if (!password) {
  console.error("Usage: npm run hash-password -- <password>");
  process.exit(1);
}
if (Buffer.byteLength(password, "utf8") > 72) {
  console.error("Password too long: bcrypt only uses the first 72 bytes.");
  process.exit(1);
}
console.log(bcrypt.hashSync(password, 10));
