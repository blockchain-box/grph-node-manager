import test from "node:test";
import assert from "node:assert/strict";
import { Interface, parseEther } from "ethers";
import { buildEnrollment, sendEnrollment } from "../dist/enrollment.js";
import { createWallet, connectWallet } from "../dist/alchemy.js";

const owner = "0x" + "1".repeat(40);
const sentryId = "0x" + "2".repeat(40);
const nodeId = "a".repeat(40);
const hash = "0x" + "3".repeat(64);
const key = Buffer.alloc(1952, 1).toString("base64");
const validator = { type: "registerValidator", agentAddress: owner, nodeId, consensusPublicKey: key,
  encryptionPublicKey: "ff".repeat(32), moniker: "home", stake: "1.25" };
const sentry = { type: "registerSentry", sentryId, nodeId, name: "edge", country: "DE",
  capacity: 10, encryptionPublicKey: "ff".repeat(32), host: "edge.example.org", port: 26656 };

test("GRPH registration uses the ML-DSA public key and no native transfer", () => {
  const tx = buildEnrollment(39876, owner, validator);
  assert.equal(tx.to, "0x0000000000000000000000000000000000000901");
  assert.equal(tx.value, "0x0");
  assert.equal(tx.chainId, "0x9bc4");
  const abi = new Interface(["function registerValidator(address,string,string,string,string,uint256)"]);
  assert.deepEqual([...abi.decodeFunctionData("registerValidator", tx.data)],
    [owner, nodeId, key, validator.encryptionPublicKey, "home", parseEther("1.25")]);
  assert.throws(() => buildEnrollment(39876, owner, {...validator, stake:"0.2"}));
  assert.throws(() => buildEnrollment(39876, owner, {...validator, consensusPublicKey:"invalid"}));
});

test("sentry host validation and uint256 platform selectors", () => {
  const abi = new Interface([
    "function registerSentry(address,string,string,uint256,string,string,string,uint256)",
    "function approveApplication(uint256)",
  ]);
  assert.equal(abi.decodeFunctionData("registerSentry", buildEnrollment(39876, owner, sentry).data)[7], 26656n);
  assert.throws(() => buildEnrollment(39876, owner, {...sentry, capacity:1000}));
  assert.throws(() => buildEnrollment(39876, owner, {...sentry, port:0}));
  const action = { type:"approveApplication", applicationId:"9007199254740993" };
  assert.equal(abi.decodeFunctionData(action.type, buildEnrollment(39876, owner, action).data)[0], 9007199254740993n);
});

test("browser SDK requires an Alchemy network and matching operator before sending", async () => {
  assert.equal(typeof createWallet, "function");
  const sent = [];
  const replies = {eth_requestAccounts:[owner], eth_chainId:"0x9bc4", alchemy_getActiveNetwork:{chainId:39876}};
  const wallet = { async request({method,params}) {
    if (method === "eth_sendTransaction") { sent.push(params[0]); return hash; }
    return replies[method];
  }};
  const action = { type:"applyToSentry", sentryId };
  assert.equal(await connectWallet(wallet, 39876), owner);
  await assert.rejects(sendEnrollment(wallet, 39876, sentryId, action), /operator/);
  await assert.rejects(sendEnrollment(wallet, 9876, owner, action), /chain/);
  assert.equal(sent.length, 0);
  assert.equal(await sendEnrollment(wallet, 39876, owner, action), hash);
  assert.deepEqual(sent, [buildEnrollment(39876, owner, action)]);
  delete replies.alchemy_getActiveNetwork;
  await assert.rejects(sendEnrollment(wallet, 39876, owner, action), /Alchemy Wallet/);
  assert.equal(sent.length, 1);
});

test("owner signs the short selector without an agent or connection transaction", async () => {
  const abi = new Interface(["function registerValidator(bytes,uint256)"]);
  for (const size of [32,1952]) {
    const bytes = Buffer.alloc(size,7);
    const action = {type:"registerValidator", consensusPublicKey:bytes.toString("base64").replace(/=+$/,""), stake:"1.25"};
    const sent = [];
    const wallet = {async request({method,params}) {
      if (method === "eth_sendTransaction") { sent.push(params[0]); return hash; }
      return {eth_requestAccounts:[owner],eth_chainId:"0x9bc4",alchemy_getActiveNetwork:{chainId:39876}}[method];
    }};
    assert.equal(await sendEnrollment(wallet,39876,owner,action),hash);
    assert.equal(sent.length,1);
    assert.equal(sent[0].from,owner);
    assert.equal(sent[0].value,"0x0");
    assert.deepEqual([...abi.decodeFunctionData("registerValidator",sent[0].data)],
      ["0x"+bytes.toString("hex"),parseEther("1.25")]);
    assert.throws(()=>buildEnrollment(39876,owner,{...action,stake:"0"}));
    assert.throws(()=>buildEnrollment(39876,owner,{...action,moniker:"incomplete"}));
  }
});
