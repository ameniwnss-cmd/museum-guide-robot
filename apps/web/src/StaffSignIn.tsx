import { type FormEvent, useState } from "react";
import { ApiError } from "./data/api.ts";
import { Drawer } from "./panels/Drawer.tsx";

const PROBLEMS: Record<string, string> = {
  "wrong-credentials": "That name or password is not right.",
  "too-many-attempts": "Too many tries. Wait a minute and try again.",
  "not-configured": "Staff sign-in is not set up. Run npm run staff:password, then restart.",
};

interface StaffSignInProps {
  onSubmit: (user: string, password: string) => Promise<void>;
  onClose: () => void;
}

export function StaffSignIn({ onSubmit, onClose }: StaffSignInProps) {
  const [user, setUser] = useState("staff");
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSending(true);
    setProblem(null);
    onSubmit(user.trim(), password)
      .then(onClose)
      .catch((error: unknown) => {
        const known = error instanceof ApiError ? PROBLEMS[error.message] : undefined;
        setProblem(known ?? "Signing in failed. Is the API running?");
        setSending(false);
      });
  };

  return (
    <Drawer title="Staff sign in" subtitle="For museum staff only" onClose={onClose}>
      <form className="sign-in" onSubmit={submit}>
        <label>
          Name
          <input
            value={user}
            autoComplete="username"
            onChange={(event) => setUser(event.target.value)}
          />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            autoComplete="current-password"
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {problem && <p role="alert">{problem}</p>}
        <button type="submit" disabled={sending || !user.trim() || !password}>
          Sign in
        </button>
      </form>
    </Drawer>
  );
}
