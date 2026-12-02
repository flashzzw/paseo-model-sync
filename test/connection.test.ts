import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHostClient } from "@getpaseo/client/node";
import { localConnectionTarget, withLocalPaseo } from "../server/connection";

const fake = vi.hoisted(() => ({connect:vi.fn(),close:vi.fn(),listHosts:vi.fn()}));
vi.mock("@getpaseo/client/node",()=>({createHostClient:vi.fn(()=>fake)}));
vi.mock("@getpaseo/client",()=>({createPaseoApi:vi.fn(()=>({config:{}}))}));
const dirs: string[]=[];
beforeEach(()=>{
  vi.clearAllMocks();
  fake.connect.mockResolvedValue(undefined);
  fake.close.mockResolvedValue(undefined);
  fake.listHosts.mockResolvedValue({self:{serverId:"fixture"}});
});
afterEach(async()=>{await Promise.all(dirs.splice(0).map(dir=>rm(dir,{recursive:true,force:true})));});
async function home(listen="0.0.0.0:6768") {
  const dir=await mkdtemp(join(tmpdir(),"model-sync-connection-")); dirs.push(dir);
  await writeFile(join(dir,"paseo.pid"),JSON.stringify({pid:100,startedAt:"fixture",listen,serverId:"fixture"}));
  await writeFile(join(dir,"local-credential"),"a".repeat(43));
  return dir;
}
it.each([["0.0.0.0:6768","127.0.0.1:6768"],["[::]:6768","[::1]:6768"],["localhost:6768","localhost:6768"],["/tmp/paseo.sock","unix:///tmp/paseo.sock"]])("restricts connections to local endpoints: %s",(input,expected)=>{
  expect(localConnectionTarget(input)).toBe(expected);
});
it("accepts raw local Windows pipes as written in the daemon lock", () => {
  const path = String.raw`\\.\pipe\paseo-fixture`;
  expect(localConnectionTarget(path)).toBe(path);
  expect(localConnectionTarget(`pipe://${path}`)).toBe(`pipe://${path}`);
});
it.each(["remote.example:6768","user:pass@127.0.0.1:6768","127.0.0.1:6768/path","127.0.0.1:6768?secret=x","pipe://remote/pipe/paseo"])("rejects unsafe target %s",input=>{
  expect(()=>localConnectionTarget(input)).toThrow();
});
it("connects without a plugin handler and closes after the work",async()=>{
  const dir=await home();
  const work=vi.fn(async()=>"done");
  expect(await withLocalPaseo(dir,work)).toBe("done");
  expect(work).toHaveBeenCalledOnce();
  expect(fake.close).toHaveBeenCalledOnce();
  expect(createHostClient).toHaveBeenCalledWith("127.0.0.1:6768",expect.objectContaining({reconnect:{enabled:false}}));
  expect(vi.mocked(createHostClient).mock.calls.at(-1)![1].transportFactory).toBeUndefined();
});
it.skipIf(process.platform !== "win32")("uses Windows pipe transport for named-pipe targets",async()=>{
  const pipe=String.raw`\\.\pipe\model-sync-connection-fixture`;
  const dir=await home(pipe);
  await withLocalPaseo(dir,async()=>undefined);
  const options=vi.mocked(createHostClient).mock.calls.at(-1)![1];
  expect(createHostClient).toHaveBeenCalledWith(pipe,expect.objectContaining({reconnect:{enabled:false}}));
  expect(options.transportFactory).toBeTypeOf("function");
});
it("rejects another daemon's identity before exposing its config API",async()=>{
  const dir=await home();
  fake.listHosts.mockResolvedValue({self:{serverId:"another"}});
  const work=vi.fn();
  await expect(withLocalPaseo(dir,work)).rejects.toThrow("无法连接本机 Paseo");
  expect(work).not.toHaveBeenCalled(); expect(fake.close).toHaveBeenCalledOnce();
});
it("redacts connection errors and rereads credentials for the next attempt",async()=>{
  const dir=await home();
  fake.connect.mockRejectedValueOnce(new Error("fixture-secret"));
  await expect(withLocalPaseo(dir,vi.fn())).rejects.toThrow("无法连接本机 Paseo");
  await writeFile(join(dir,"local-credential"),"b".repeat(43));
  await withLocalPaseo(dir,async()=>undefined);
  const options=vi.mocked(createHostClient).mock.calls.at(-1)![1];
  expect(options.localCredential?.()).toBe("b".repeat(43));
  expect(fake.close).toHaveBeenCalledTimes(2);
});
