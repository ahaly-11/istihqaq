import { describe, expect, it } from "vitest";
import { build } from "esbuild";
import express from "express";
import fs from "fs";
import type { Server } from "http";
import type { AddressInfo } from "net";
import path from "path";
import { resolveListenHost } from "./env";
import { resolveTrustProxy } from "./health";
import { devAllowedHosts } from "./vite";

const projectRoot = path.resolve(import.meta.dirname, "../..");

describe("عنوان ربط الخادم", () => {
  it("يربط على 127.0.0.1 في التطوير افتراضيًا", () => {
    expect(resolveListenHost({ NODE_ENV: "development" })).toBe("127.0.0.1");
  });

  it("يربط على 0.0.0.0 خارج التطوير افتراضيًا", () => {
    expect(resolveListenHost({ NODE_ENV: "production" })).toBe("0.0.0.0");
    expect(resolveListenHost({})).toBe("0.0.0.0");
  });

  it("يحترم HOST عند ضبطه صراحة", () => {
    expect(resolveListenHost({ NODE_ENV: "development", HOST: "0.0.0.0" })).toBe("0.0.0.0");
    expect(resolveListenHost({ NODE_ENV: "production", HOST: "10.0.0.5" })).toBe("10.0.0.5");
  });
});

describe("أسماء المضيف المقبولة في خادم التطوير", () => {
  it("لا يقبل أي اسم افتراضيًا، ويضيف Codespaces وحده، وما يُذكر في DEV_ALLOWED_HOSTS", () => {
    expect(devAllowedHosts({})).toEqual([]);
    expect(devAllowedHosts({ CODESPACES: "true" })).toEqual([".app.github.dev"]);
    expect(devAllowedHosts({ DEV_ALLOWED_HOSTS: " my-laptop.local, ,.tunnel.dev " })).toEqual([
      "my-laptop.local",
      ".tunnel.dev",
    ]);
  });
});

describe("الثقة بالوكيل العكسي", () => {
  it("يثق بقفزة واحدة في الإنتاج ولا يثق بأي وكيل في التطوير افتراضيًا", () => {
    expect(resolveTrustProxy({ NODE_ENV: "production" })).toBe(1);
    expect(resolveTrustProxy({ NODE_ENV: "development" })).toBe(false);
    expect(resolveTrustProxy({})).toBe(false);
  });

  it("يحترم TRUST_PROXY: عدد قفزات أو true/false أو قائمة عناوين", () => {
    expect(resolveTrustProxy({ NODE_ENV: "production", TRUST_PROXY: "2" })).toBe(2);
    expect(resolveTrustProxy({ NODE_ENV: "production", TRUST_PROXY: "0" })).toBe(false);
    expect(resolveTrustProxy({ NODE_ENV: "production", TRUST_PROXY: "false" })).toBe(false);
    expect(resolveTrustProxy({ NODE_ENV: "development", TRUST_PROXY: "TRUE" })).toBe(true);
    expect(
      resolveTrustProxy({ NODE_ENV: "production", TRUST_PROXY: " loopback, 10.0.0.0/8 " })
    ).toBe("loopback, 10.0.0.0/8");
  });

  it("يجعل req.secure صحيحًا خلف وكيل يمرر X-Forwarded-Proto: https", async () => {
    async function probe(env: Record<string, string>) {
      const app = express();
      app.set("trust proxy", resolveTrustProxy(env));
      app.get("/probe", (req, res) =>
        res.json({ secure: req.secure, protocol: req.protocol, ip: req.ip })
      );
      const server = await new Promise<Server>(resolve => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
      });
      try {
        const res = await fetch(
          `http://127.0.0.1:${(server.address() as AddressInfo).port}/probe`,
          { headers: { "X-Forwarded-Proto": "https", "X-Forwarded-For": "203.0.113.7" } }
        );
        return (await res.json()) as { secure: boolean; protocol: string; ip: string };
      } finally {
        await new Promise(resolve => server.close(resolve));
      }
    }
    expect(await probe({ NODE_ENV: "production" })).toEqual({
      secure: true,
      protocol: "https",
      ip: "203.0.113.7",
    });
    const dev = await probe({ NODE_ENV: "development" });
    expect(dev).toMatchObject({ secure: false, protocol: "http" });
    expect(dev.ip).not.toBe("203.0.113.7");
  });
});

describe("حزمة الإنتاج لا تحتاج اعتماديات التطوير", () => {
  it("لا تستورد dist/index.js أي حزمة من devDependencies استيرادًا ثابتًا (Vite وإضافاته تُحمَّل ديناميكيًا في التطوير فقط)", async () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf-8")) as {
      devDependencies: Record<string, string>;
    };
    const devOnly = new Set(Object.keys(pkg.devDependencies));
    // Same flags as the "build" script: esbuild server/_core/index.ts --platform=node --packages=external --bundle --format=esm
    const result = await build({
      entryPoints: [path.join(projectRoot, "server/_core/index.ts")],
      absWorkingDir: projectRoot,
      platform: "node",
      packages: "external",
      bundle: true,
      format: "esm",
      write: false,
      metafile: true,
      outdir: path.join(projectRoot, "dist"),
      logLevel: "silent",
    });
    const packageName = (specifier: string) =>
      specifier.startsWith("@")
        ? specifier.split("/").slice(0, 2).join("/")
        : specifier.split("/")[0];
    const imports = Object.values(result.metafile.outputs).flatMap(output => output.imports);
    const staticDevImports = imports
      .filter(
        entry =>
          entry.external &&
          entry.kind === "import-statement" &&
          devOnly.has(packageName(entry.path))
      )
      .map(entry => entry.path);
    expect(staticDevImports).toEqual([]);
    // Vite itself stays reachable for development through a dynamic import.
    expect(imports.some(entry => entry.path === "vite" && entry.kind === "dynamic-import")).toBe(
      true
    );
    const bundled = Object.keys(result.metafile.inputs);
    expect(
      bundled.some(input => input.startsWith("vite.config") || input.startsWith("vite.analytics"))
    ).toBe(false);
  }, 60_000);
});
