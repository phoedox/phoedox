import "urlpattern-polyfill";
// Before any component: the theme stylesheet joins every component's styles.
import { syncTheme } from "./theme-runtime";
import { currentProject, currentUser } from "./state";
import "./components/app";
import { watchStaleBuild } from "./stale-build";
import { watchPrefetch } from "./prefetch";

watchStaleBuild();
watchPrefetch();

syncTheme(() => ({ user: currentUser.get()?.id ?? "", project: currentProject.get()?.slug ?? "" }));
