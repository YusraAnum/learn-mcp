import { createRoot } from "react-dom/client";
import "../library/widget.css";
import { TaskStatus } from "./TaskStatus.tsx";

createRoot(document.getElementById("root")!).render(<TaskStatus />);
