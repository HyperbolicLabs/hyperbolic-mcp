import * as fs from "fs";
import { Client } from "ssh2";
/**
 * Result of a remote command execution.
 *
 * `code` is the exit code reported by the SSH stream's `close` event, or
 * `null` when the command never ran to completion (no connection, exec
 * error, or termination by a signal — see `signal`). Callers must decide
 * success/failure from `code`, not by parsing `stdout`/`stderr`.
 */
export interface SSHCommandResult {
  stdout: string;
  stderr: string;
  code: number | null;
  signal?: string;
}

/**
 * Singleton class to manage SSH connections
 */
class SSHManager {
  private static instance: SSHManager;
  private sshClient: Client | null = null;
  private connected = false;
  private host: string | null = null;
  private username: string | null = null;

  /**
   * Private constructor for singleton pattern
   */
  private constructor() {}

  /**
   * Get the SSHManager instance
   */
  public static getInstance(): SSHManager {
    if (!SSHManager.instance) {
      SSHManager.instance = new SSHManager();
    }
    return SSHManager.instance;
  }

  /**
   * Check if there's an active SSH connection
   */
  public isConnected(): boolean {
    return this.connected && this.sshClient !== null;
  }

  /**
   * Establish SSH connection
   * @param host Hostname or IP address of the remote server
   * @param username SSH username for authentication
   * @param password Optional SSH password for authentication
   * @param privateKeyPath Optional path to private key file
   * @param port SSH port number (default: 22)
   * @param timeout Connection timeout in milliseconds (default: 10000)
   */
  public async connect(
    host: string,
    username: string,
    password?: string,
    privateKeyPath?: string,
    port: number = 22,
    timeout: number = 10000
  ): Promise<string> {
    try {
      // Close existing connection if any
      await this.disconnect();

      // Initialize new client
      this.sshClient = new Client();

      // Get default key path from environment
      const defaultKeyPath =
        process.env.SSH_PRIVATE_KEY_PATH || "~/.ssh/id_rsa";
      const expandedDefaultKeyPath = defaultKeyPath.replace(
        /^~/,
        process.env.HOME || ""
      );

      // Connect options
      let connectOptions: any = {
        host,
        port,
        username,
        readyTimeout: timeout,
      };

      if (password) {
        connectOptions.password = password;
      } else {
        const keyPath = privateKeyPath || expandedDefaultKeyPath;
        const expandedKeyPath = keyPath.replace(/^~/, process.env.HOME || "");

        if (!fs.existsSync(expandedKeyPath)) {
          return `SSH Key Error: Key file not found at ${expandedKeyPath}`;
        }

        try {
          connectOptions.privateKey = fs.readFileSync(expandedKeyPath);
        } catch (error) {
          return `SSH Key Error: Failed to read key file ${expandedKeyPath}: ${error}`;
        }
      }

      // console.error(`Attempting to connect to ${host}:${port} as ${username}`);

      return new Promise<string>((resolve, reject) => {
        if (!this.sshClient) {
          reject("SSH client not initialized");
          return;
        }

        // Set a connection timeout
        const timeoutId = setTimeout(() => {
          if (this.sshClient && !this.connected) {
            this.sshClient.end();
            reject(
              `SSH Connection Error: Connection timeout after ${timeout}ms`
            );
          }
        }, timeout);

        this.sshClient
          .on("ready", () => {
            clearTimeout(timeoutId);
            this.connected = true;
            this.host = host;
            this.username = username;
            console.error(`SSH connection established to ${host}`);
            resolve(`Successfully connected to ${host} as ${username}`);
          })
          .on("error", (err) => {
            clearTimeout(timeoutId);
            this.connected = false;
            const errorMessage = err
              ? err.message || String(err)
              : "Unknown error";
            console.error(`SSH connection error: ${errorMessage}`);
            reject(`SSH Connection Error: ${errorMessage}`);
          })
          .connect(connectOptions);
      });
    } catch (e) {
      this.connected = false;
      const errorMessage = e
        ? e instanceof Error
          ? e.message
          : String(e)
        : "Unknown error";
      console.error(`SSH connection exception: ${errorMessage}`);
      return `SSH Connection Error: ${errorMessage}`;
    }
  }

  /**
   * Execute command on connected server
   * @param command Command to execute
   * @returns The command's stdout, stderr and exit code. `code` is `0` on
   * success and non-zero (or `null` if the command never completed) on
   * failure — callers must use it to decide the outcome instead of
   * inferring success from the absence of stderr.
   */
  public async execute(command: string): Promise<SSHCommandResult> {
    if (!this.isConnected() || !this.sshClient) {
      return {
        stdout: "",
        stderr: "No active SSH connection. Please connect first.",
        code: null,
      };
    }

    return new Promise<SSHCommandResult>((resolve) => {
      try {
        this.sshClient!.exec(command, (err, stream) => {
          if (err) {
            this.connected = false;
            const errorMessage = err.message || String(err);
            console.error(`SSH command error: ${errorMessage}`);
            resolve({ stdout: "", stderr: errorMessage, code: null });
            return;
          }

          let stdout = "";
          let stderr = "";

          stream
            .on("close", (code: number, signal: string) => {
              console.error(`Command completed with exit code: ${code}`);
              resolve({
                stdout,
                stderr,
                // ssh2 reports no numeric code when the command is killed
                // by a signal; normalize that to null so callers can rely
                // on `code === 0` meaning success.
                code: typeof code === "number" ? code : null,
                signal: signal || undefined,
              });
            })
            .on("data", (data: Buffer) => {
              const chunk = data.toString();
              stdout += chunk;
              if (chunk.trim()) {
                console.error(`SSH stdout: ${chunk.trim()}`);
              }
            })
            .stderr.on("data", (data: Buffer) => {
              const chunk = data.toString();
              stderr += chunk;
              if (chunk.trim()) {
                console.error(`SSH stderr: ${chunk.trim()}`);
              }
            });
        });
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        console.error(`SSH execute exception: ${errorMessage}`);
        resolve({ stdout: "", stderr: errorMessage, code: null });
      }
    });
  }

  /**
   * Close SSH connection
   */
  public async disconnect(): Promise<void> {
    if (this.sshClient) {
      this.sshClient.end();
    }
    this.connected = false;
    this.host = null;
    this.username = null;
  }

  /**
   * Get current connection information
   */
  public getConnectionInfo(): string {
    if (this.isConnected()) {
      return `Connected to ${this.host} as ${this.username}`;
    }
    return "Not connected";
  }
}

// Export the singleton instance
export const sshManager = SSHManager.getInstance();
