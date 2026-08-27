#!/usr/bin/env node

import { main } from "../src/index.js";

const args = ["aider", ...process.argv.slice(2)];
main(args);
