#!/usr/bin/env node
import { json } from 'node:stream/consumers';
import { provision, type ProvisionRequest } from './provision.js';

try {
  const args = process.argv.slice(2);
  const [flag, value] = args;
  if (args.length && (args.length !== 2 || !['--approve', '--lookup'].includes(flag)))
    throw Error('Usage: grph-provision [--approve PLAN_HASH | --lookup INSTANCE_ID] < vm.json');
  const spec = await json(process.stdin) as ProvisionRequest;
  const result = await provision(spec, flag === '--approve' ? {approval:value} : {instanceId:value});
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Provisioning failed');
  if (process.argv[2] === '--approve') console.error('Check the provider console before retrying a create request.');
  process.exitCode = 1;
}
