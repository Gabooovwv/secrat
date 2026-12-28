// Fixed demo scenarios only. The host server makes and records the actual decision.
export const actions = [
  { id: "success", label: "Successful login" },
  { id: "failure", label: "Failed login" },
  { id: "register", label: "Try registration" },
  { id: "ai", label: "Try as GPTBot" },
];

export async function simulate(id) {
  const login = id === "success" || id === "failure";
  try {
    const response = await fetch(login ? "/api/login" : "/api/register", {
      method: "POST",
      mode: "same-origin",
      credentials: "omit",
      redirect: "error",
      headers: { "X-Demo-Scenario": id },
    });
    if (login && response.status === 401) return "Login failed · 401";
    if (!login && response.status === 403) return "Registration blocked · 403";
    if (response.status === 204) return login ? "Login successful · 204" : "Registration allowed · 204";
    return "Unexpected response · " + response.status;
  } catch {
    return "Could not reach the demo server. Please try again.";
  }
}
