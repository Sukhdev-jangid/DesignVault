import { ChildProcess, spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { app } from 'electron';
import { ensureStorageDirectories } from './storageConfig';

export interface BackendConnectionInfo {
  baseUrl: string;
  token: string;
  port: number;
  dataDir: string;
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to bind ephemeral localhost port')));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function probeHealth(port: number, token: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/health',
        timeout: 1500,
        headers: {
          'X-DesignVault-Token': token,
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      },
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

interface PythonLaunchSpec {
  command: string;
  args: string[];
  cwd: string;
}

export class PythonEngineManager {
  private child: ChildProcess | null = null;
  private logStream: fs.WriteStream | null = null;
  private connectionInfo: BackendConnectionInfo | null = null;
  private stopping = false;

  private resolveLaunchSpec(): PythonLaunchSpec {
    if (app.isPackaged) {
      const engineRoot = path.join(process.resourcesPath, 'python-engine');
      const exeName = process.platform === 'win32' ? 'designvault-engine.exe' : 'designvault-engine';
      const pyInstallerExe = path.join(engineRoot, exeName);
      if (fs.existsSync(pyInstallerExe)) {
        return {
          command: pyInstallerExe,
          args: [],
          cwd: engineRoot,
        };
      }

      // Fallback: embeddable Python runtime bundled inside resources/python-engine/python
      const embedPython = path.join(
        engineRoot,
        'python',
        process.platform === 'win32' ? 'python.exe' : 'bin/python3',
      );
      const entryScript = path.join(engineRoot, 'app_root', 'main.py');
      if (fs.existsSync(embedPython) && fs.existsSync(entryScript)) {
        return {
          command: embedPython,
          args: [entryScript],
          cwd: path.join(engineRoot, 'app_root'),
        };
      }

      throw new Error(`Bundled Python engine not found in ${engineRoot}`);
    }

    // Development environment
    const projectRoot = path.resolve(__dirname, '..');
    const pythonDir = path.join(projectRoot, 'python_engine');
    const venvPython =
      process.platform === 'win32'
        ? path.join(pythonDir, '.venv', 'Scripts', 'python.exe')
        : path.join(pythonDir, '.venv', 'bin', 'python');

    const command = fs.existsSync(venvPython)
      ? venvPython
      : process.platform === 'win32'
        ? 'python'
        : 'python3';

    return {
      command,
      args: [path.join(pythonDir, 'main.py')],
      cwd: pythonDir,
    };
  }

  public async start(dataDir: string): Promise<BackendConnectionInfo> {
    if (this.child && this.connectionInfo) {
      return this.connectionInfo;
    }

    this.stopping = false;
    ensureStorageDirectories(dataDir);

    const port = await findFreePort();
    const token = crypto.randomBytes(32).toString('hex');
    const spec = this.resolveLaunchSpec();

    const logFile = path.join(dataDir, 'logs', 'python-engine.log');
    this.logStream = fs.createWriteStream(logFile, { flags: 'a' });
    this.logStream.write(
      `\n[${new Date().toISOString()}] Starting Python engine: ${spec.command} ${spec.args.join(' ')} on 127.0.0.1:${port}\n`,
    );

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DESIGNVAULT_HOST: '127.0.0.1',
      DESIGNVAULT_PORT: String(port),
      DESIGNVAULT_TOKEN: token,
      DESIGNVAULT_DATA_DIR: dataDir,
      PYTHONUNBUFFERED: '1',
      OMP_NUM_THREADS: '4',
    };

    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    this.child = child;

    child.stdout?.on('data', (chunk: Buffer) => {
      this.logStream?.write(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      this.logStream?.write(chunk);
    });

    let exitError: string | null = null;
    child.once('exit', (code, signal) => {
      this.logStream?.write(
        `\n[${new Date().toISOString()}] Python engine exited (code=${code}, signal=${signal})\n`,
      );
      if (!this.stopping) {
        exitError = `Python processing engine exited unexpectedly (code=${code}, signal=${signal})`;
      }
      this.child = null;
      this.connectionInfo = null;
    });

    // Wait until /api/health responds 200
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (exitError) {
        throw new Error(exitError);
      }
      const healthy = await probeHealth(port, token);
      if (healthy) {
        this.connectionInfo = {
          baseUrl: `http://127.0.0.1:${port}`,
          token,
          port,
          dataDir,
        };
        return this.connectionInfo;
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    await this.stop();
    throw new Error('Timed out waiting for DesignVault Python processing engine to start.');
  }

  public getConnectionInfo(): BackendConnectionInfo | null {
    return this.connectionInfo;
  }

  public async restart(newDataDir: string): Promise<BackendConnectionInfo> {
    await this.stop();
    return this.start(newDataDir);
  }

  public async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    if (!child) {
      this.logStream?.end();
      this.logStream = null;
      this.connectionInfo = null;
      return;
    }

    const pid = child.pid;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };

      child.once('exit', finish);

      try {
        child.kill('SIGTERM');
      } catch {
        finish();
      }

      setTimeout(() => {
        if (!settled && pid) {
          if (process.platform === 'win32') {
            execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => finish());
          } else {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
            finish();
          }
        }
      }, 2500);
    });

    this.child = null;
    this.connectionInfo = null;
    this.logStream?.end();
    this.logStream = null;
  }
}
