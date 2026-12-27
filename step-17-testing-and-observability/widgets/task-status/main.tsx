import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { TaskStatus } from "./TaskStatus.tsx";

createRoot(document.getElementById("root")!).render(<TaskStatus />);
