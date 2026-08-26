#!/usr/bin/env node

// apps/cli/bin/keyking.js — KeyKing Helper CLI executable
import { main } from "../src/index.js";

main().catch((err) => {
  console.error("\x1b[31m[KeyKing CLI Error]:\x1b[0m", err.message || err);
  process.exit(1);
});
