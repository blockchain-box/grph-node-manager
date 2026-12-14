#!/usr/bin/env node
import { runNode } from './manager.js';

try {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 1024 * 1024) throw new Error('Request too large');
  }
  console.log(JSON.stringify(await runNode(JSON.parse(input))));
} catch (error) {
  const message = error instanceof Error ? error.message : 'Node operation failed';
  console.log(JSON.stringify({ error: message }));
  process.exitCode = 1;
}
