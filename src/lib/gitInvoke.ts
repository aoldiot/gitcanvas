import { invoke as call } from "@tauri-apps/api/core";

let pending = 0;
let restarting = false;

// All repository commands pass through this gate, including worktree refreshes.
export const invoke: typeof call = async (cmd, args, options) => {
  if (restarting) throw new Error("正在重启 GitCanvas");
  pending++;
  try {
    return await call(cmd, args, options);
  } finally {
    pending--;
  }
};

export async function restartWhenIdle(relaunch: () => Promise<void>) {
  if (pending || restarting) throw new Error("Git 操作尚未完成，请稍后再试。");
  restarting = true;
  try {
    await relaunch();
  } catch (error) {
    restarting = false;
    throw error;
  }
}
