import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { sshManager } from "../src/ssh-manager.ts";

/**
 * Fake ssh2 stream: an EventEmitter for stdout with a separate EventEmitter
 * for stderr, mirroring the ClientChannel surface SSHManager.execute()
 * uses (on("close") / on("data") / .stderr).
 */
class FakeStream extends EventEmitter {
  stderr = new EventEmitter();
}

interface FakeClientOptions {
  execError?: Error;
}

/** Fake ssh2 Client exposing only the exec() surface execute() needs. */
function makeFakeClient(stream: FakeStream, opts: FakeClientOptions = {}) {
  return {
    exec(
      _command: string,
      cb: (err: Error | null, stream: FakeStream) => void,
    ) {
      cb(opts.execError ?? null, stream);
    },
  };
}

/** Point the singleton at a fake client so execute() can be tested offline. */
function armFakeClient(stream: FakeStream, opts: FakeClientOptions = {}) {
  (sshManager as any).connected = true;
  (sshManager as any).sshClient = makeFakeClient(stream, opts);
}

function disarm() {
  (sshManager as any).connected = false;
  (sshManager as any).sshClient = null;
}

describe("SSHManager.execute()", () => {
  afterEach(disarm);

  it("returns stdout and exit code 0 on success", async () => {
    const stream = new FakeStream();
    armFakeClient(stream);

    const promise = sshManager.execute("echo hello");
    stream.emit("data", Buffer.from("hello\n"));
    stream.emit("close", 0, "");

    const result = await promise;
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "hello\n");
    assert.equal(result.stderr, "");
  });

  it("reports failure for a non-zero exit with no output (issue #6)", async () => {
    // Regression test for #6: `false` exits 1 with no stdout/stderr.
    // The old code resolved "" here, which remote-shell read as success.
    const stream = new FakeStream();
    armFakeClient(stream);

    const promise = sshManager.execute("false");
    stream.emit("close", 1, "");

    const result = await promise;
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  });

  it("preserves stderr and stdout on a non-zero exit", async () => {
    const stream = new FakeStream();
    armFakeClient(stream);

    const promise = sshManager.execute("ls /nonexistent");
    stream.emit("data", Buffer.from("partial output\n"));
    stream.stderr.emit("data", Buffer.from("ls: /nonexistent: No such file\n"));
    stream.emit("close", 2, "");

    const result = await promise;
    assert.equal(result.code, 2);
    assert.equal(result.stdout, "partial output\n");
    assert.equal(result.stderr, "ls: /nonexistent: No such file\n");
  });

  it("stderr alone does not imply failure when the exit code is 0", async () => {
    const stream = new FakeStream();
    armFakeClient(stream);

    const promise = sshManager.execute("cmd-with-warning");
    stream.stderr.emit("data", Buffer.from("warning: something\n"));
    stream.emit("close", 0, "");

    const result = await promise;
    assert.equal(result.code, 0);
    assert.equal(result.stderr, "warning: something\n");
  });

  it("signal termination reports a null code and the signal", async () => {
    const stream = new FakeStream();
    armFakeClient(stream);

    const promise = sshManager.execute("sleep 100");
    stream.emit("close", undefined, "SIGTERM");

    const result = await promise;
    assert.equal(result.code, null);
    assert.equal(result.signal, "SIGTERM");
  });

  it("exec error resolves with a null code and disconnects", async () => {
    const stream = new FakeStream();
    armFakeClient(stream, { execError: new Error("Unable to execute") });

    const result = await sshManager.execute("true");
    assert.equal(result.code, null);
    assert.match(result.stderr, /Unable to execute/);
    assert.equal(sshManager.isConnected(), false);
  });

  it("no active connection resolves with a null code", async () => {
    disarm();

    const result = await sshManager.execute("true");
    assert.equal(result.code, null);
    assert.match(result.stderr, /No active SSH connection/);
  });
});
