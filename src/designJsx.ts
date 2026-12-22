import { transform } from "sucrase";
import react from "../node_modules/react/umd/react.production.min.js?raw";
import reactDom from "../node_modules/react-dom/umd/react-dom.production.min.js?raw";

// Return source for the sandbox. Never evaluate generated code in the editor.
export function jsxDocument(code: string) {
  const compiled = transform(code.replace(/^\s*export\s+default\s+/m, ""), { transforms: ["jsx", "typescript"], filePath: "App.tsx" }).code;
  const body = compiled + '\nReactDOM.createRoot(document.getElementById("app")).render(React.createElement(App));';
  return '<div id="app"></div><script>' + react + "\n" + reactDom + "\n" + body.replace(/<\/script/gi, "<\\/script") + "</script>";
}
