import { save } from "@tauri-apps/plugin-dialog";
import { RepoExportArgs, RepoScope, repoExport } from "./backend";

const STEM: Record<RepoScope, string> = {
  all: "repo",
  library: "library",
  library_folder: "library-folder",
  score: "score",
  courses: "courses",
  course_category: "course-category",
  tempo: "tempo",
  task: "tempo-task",
};

/** Ask for a target path, write the package, return its path (null = user cancelled). */
export async function exportRepo(
  scope: RepoScope,
  ids: Partial<Pick<RepoExportArgs, "folderId" | "categoryId" | "scoreId" | "taskId">> = {},
): Promise<string | null> {
  const day = new Date().toISOString().slice(0, 10);
  const picked = await save({
    defaultPath: `drumcombo-${STEM[scope]}-${day}.json`,
    filters: [{ name: "JSON", extensions: ["json"] }],
  });
  if (!picked) return null;
  const res = await repoExport({ path: picked, scope, ...ids });
  return res.path;
}
