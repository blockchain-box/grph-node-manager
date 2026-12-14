import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { preview, provision } from '../dist/provision.js';

const spec = {provider:'hetzner', name:'grph-east', size:'cx33', region:'fsn1',
  sshKeyId:12, nodeVersion:'24.16.0', nodeSha256:'c'.repeat(64)};
const token = 'mock-controller-token';

test('preview is offline, approval binds configuration and rejects injected boot commands', async () => {
  const request = async () => assert.fail('Unexpected cloud call');
  const plan = await provision(spec,{request});
  assert.equal(plan.body.location,'fsn1');
  assert.equal(plan.body.server_type,'cx33');
  assert.match(plan.body.user_data,/loginctl enable-linger grph/);
  assert.match(plan.body.user_data,/sha256sum --check/);
  execFileSync('bash',['-n'],{input:plan.body.user_data});
  for (const change of [{name:'other'}, {size:'cx43'}, {provider:'digitalocean'}, {sshKeyId:42}])
    await assert.rejects(provision({...spec,...change},{approval:plan.approval,request,token}), /Review/);
  assert.throws(() => preview({...spec,nodeVersion:'24.9.9; exit'}), /Pin/);
  assert.throws(() => preview({...spec,provider:'constructor'}), /Unsupported/);
});

test('Hetzner creation passes SSH key and returns a target without credentials', async () => {
  const request = async (url, opts) => {
    assert.equal(url,'https://api.hetzner.cloud/v1/servers');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.method,'POST');
    assert.equal(opts.headers.Authorization,'Bearer '+token);
    assert.ok(!opts.body.includes(token));
    assert.deepEqual(JSON.parse(opts.body).ssh_keys,[12]);
    return Response.json({server:{id:123,name:spec.name,public_net:{ipv4:{ip:'192.0.2.1'}}}});
  };
  const result = await provision(spec,{approval:preview(spec).approval,request,token});
  assert.deepEqual(result.target,{type:'cloud',provider:spec.provider,instanceId:'123',user:'grph',host:'192.0.2.1'});
  assert.ok(!JSON.stringify(result).includes(token));
});

test('DigitalOcean pending allocation resumes with GET only and selects public IPv4', async () => {
  const vm = {...spec,provider:'digitalocean',size:'s-4vcpu-8gb',region:'fra1'};
  const droplet = {id:456,name:spec.name};
  const request = async (url, opts) => {
    if (opts.method === 'POST') {
      assert.equal(url,'https://api.digitalocean.com/v2/droplets');
      assert.equal(JSON.parse(opts.body).region,'fra1');
      return Response.json({droplet});
    }
    assert.equal(opts.method,'GET');
    assert.equal(url,'https://api.digitalocean.com/v2/droplets/456');
    return Response.json({droplet:{...droplet,networks:{v4:[{type:'private',ip_address:'10.0.0.1'},{type:'public',ip_address:'192.0.2.2'}]}}});
  };
  const pending = await provision(vm,{approval:preview(vm).approval,request,token});
  assert.equal(pending.target,undefined);
  assert.equal(pending.instanceId,'456');
  const result = await provision(vm,{instanceId:pending.instanceId,request,token});
  assert.equal(result.target.host,'192.0.2.2');
  await assert.rejects(provision({...vm,name:'wrong'},{instanceId:'456',request,token}), /identity/);
});

test('creation never retries or discloses provider error contents', async () => {
  let calls = 0;
  const request = async () => { calls++; return new Response(token,{status:503}); };
  await assert.rejects(provision(spec,{approval:preview(spec).approval,request,token}),
    error => error.message.includes('503') && !error.message.includes(token));
  assert.equal(calls,1);
});
