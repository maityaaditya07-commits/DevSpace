import { readUser, useUserJson, writeUser } from "./store";

export type KnowledgeFile = { name: string; text: string };
export type Project = { id: string; name: string; instructions: string; files: KnowledgeFile[]; updated: number };
const NONE: Project[] = [];

export const useProjects = () => useUserJson<Project[]>("projects", NONE);

export function saveProject(project: Project) {
  const rest = readUser<Project[]>("projects", NONE).filter((p) => p.id !== project.id);
  writeUser("projects", [{ ...project, updated: Date.now() }, ...rest]);
}
export function deleteProject(id: string) {
  writeUser("projects", readUser<Project[]>("projects", NONE).filter((p) => p.id !== id));
}
