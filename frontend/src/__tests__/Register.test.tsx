// FUNCTION: creating an account (src/screens/Register.tsx)
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it, vi } from "vitest";
import Register from "../screens/Register.tsx";
import { Where, bodyOf, json, networkDown, stubApi } from "./helpers.tsx";

vi.mock("../screens/AuthLayout.tsx", () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

function renderRegister() {
  return render(
    <MemoryRouter initialEntries={["/register"]}>
      <Routes>
        <Route path="/register" element={<Register />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

const nameInput = () => screen.getByLabelText("Name");
const emailInput = () => screen.getByLabelText("UMBC email");
const passwordInput = () => screen.getByLabelText("Password");
const createButton = () => screen.getByRole("button", { name: /Create account|Creating account/ });

async function fill(values: { name?: string; email?: string; password?: string } = {}) {
  const { name = "Jane Doe", email = "jane@umbc.edu", password = "password123" } = values;
  const user = userEvent.setup();
  if (name) await user.type(nameInput(), name);
  if (email) await user.type(emailInput(), email);
  if (password) await user.type(passwordInput(), password);
  return user;
}

describe("inline validation", () => {
  it("shows no errors on a fresh form", () => {
    renderRegister();
    expect(screen.queryByText(/Enter your/)).not.toBeInTheDocument();
  });

  it("shows a field's problem only after the person leaves it", async () => {
    renderRegister();
    const user = userEvent.setup();
    await user.type(emailInput(), "jane@gmail.com");
    expect(screen.queryByText("Use your @umbc.edu email address.")).not.toBeInTheDocument();
    await user.tab();
    expect(screen.getByText("Use your @umbc.edu email address.")).toBeInTheDocument();
    expect(emailInput()).toHaveAttribute("aria-invalid", "true");
  });

  it.each(["jane@umbc.edu.example.com", "jane@mail.umbc.edu", "jane@gmail.com"])("rejects %s", async email => {
    renderRegister();
    const user = await fill({ email });
    await user.tab();
    expect(screen.getByText("Use your @umbc.edu email address.")).toBeInTheDocument();
  });

  it("accepts an upper-case UMBC address", async () => {
    renderRegister();
    const user = await fill({ email: "JANE@UMBC.EDU" });
    await user.tab();
    expect(screen.queryByText(/Use your @umbc.edu/)).not.toBeInTheDocument();
  });

  it("limits the name to 50 characters", async () => {
    renderRegister();
    const user = userEvent.setup();
    await user.click(nameInput());
    await user.paste("x".repeat(51));
    await user.tab();
    expect(screen.getByText("Use at most 50 characters.")).toBeInTheDocument();
  });

  it("limits the password to 128 characters", async () => {
    renderRegister();
    const user = userEvent.setup();
    await user.click(passwordInput());
    await user.paste("x".repeat(129));
    await user.tab();
    expect(screen.getByText("Use at most 128 characters.")).toBeInTheDocument();
  });

  it("ticks the password rule once it is long enough", async () => {
    renderRegister();
    const user = userEvent.setup();
    const hint = () => screen.getByText(/At least 8 characters/);
    expect(hint()).not.toHaveClass("met");
    await user.type(passwordInput(), "1234567");
    expect(hint()).not.toHaveClass("met");
    await user.type(passwordInput(), "8");
    expect(hint()).toHaveClass("met");
  });

  it("toggles password visibility", async () => {
    renderRegister();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(passwordInput()).toHaveAttribute("type", "text");
  });
});

describe("submitting", () => {
  it("shows every problem at once and sends nothing when the form is empty", async () => {
    const fetchMock = stubApi({});
    renderRegister();
    await userEvent.setup().click(createButton());
    expect(screen.getByText("Enter your name.")).toBeInTheDocument();
    expect(screen.getByText("Enter your UMBC email.")).toBeInTheDocument();
    expect(screen.getByText("Use at least 8 characters.")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats a whitespace-only name as empty", async () => {
    const fetchMock = stubApi({});
    renderRegister();
    const user = await fill({ name: "   " });
    await user.click(createButton());
    expect(screen.getByText("Enter your name.")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts trimmed values, then sends the person to Log in with their email filled in", async () => {
    const fetchMock = stubApi({ "POST /users": { message: "User created successfully!", user_id: 1, username: "Jane Doe" } });
    renderRegister();
    const user = await fill({ name: "  Jane Doe ", email: " jane@umbc.edu " });
    await user.click(createButton());
    const where = await screen.findByTestId("where");
    expect(where).toHaveTextContent("/login");
    expect(JSON.parse(where.dataset.state!)).toEqual({ registered: true, email: "jane@umbc.edu" });
    expect(bodyOf(fetchMock.mock.calls[0])).toEqual({ username: "Jane Doe", email: "jane@umbc.edu", password: "password123" });
  });

  it("disables the button while the request runs", async () => {
    let release!: () => void;
    stubApi({ "POST /users": () => new Promise<Response>(r => { release = () => r(json({})); }) });
    renderRegister();
    const user = await fill();
    await user.click(createButton());
    expect(createButton()).toBeDisabled();
    release();
    await screen.findByTestId("where");
  });
});

describe("server errors", () => {
  it("409: says the email is taken and links to Log in with the email passed along", async () => {
    stubApi({ "POST /users": json({ detail: "An account with this email already exists" }, 409) });
    renderRegister();
    const user = await fill();
    await user.click(createButton());
    expect(await screen.findByText(/An account with this email already exists/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Log in instead" })).toHaveAttribute("href", "/login");
  });

  it("422: puts the server's message under the field it names, without the 'Value error' prefix", async () => {
    stubApi({ "POST /users": json({ detail: [{ loc: ["body", "email"], msg: "Value error, Use your @umbc.edu email address" }] }, 422) });
    renderRegister();
    const user = await fill();
    await user.click(createButton());
    expect(await screen.findByText("Use your @umbc.edu email address")).toBeInTheDocument();
    expect(emailInput()).toHaveAttribute("aria-invalid", "true");
  });

  it("422 for an unknown field: shows a general message", async () => {
    stubApi({ "POST /users": json({ detail: [{ loc: ["body", "role"], msg: "nope" }] }, 422) });
    renderRegister();
    const user = await fill();
    await user.click(createButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("Please check the form and try again.");
  });

  it("429: shows the sign-up limit message", async () => {
    stubApi({ "POST /users": json({ detail: "Too many attempts. Try again in 60 minute(s)." }, 429) });
    renderRegister();
    const user = await fill();
    await user.click(createButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many attempts. Try again in 60 minute(s).");
  });

  it("500 without a JSON body: shows a generic message", async () => {
    stubApi({ "POST /users": new Response("oops", { status: 500 }) });
    renderRegister();
    const user = await fill();
    await user.click(createButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not create the account. Try again.");
  });

  it("network failure: says the server can't be reached and re-enables the button", async () => {
    stubApi({ "POST /users": networkDown });
    renderRegister();
    const user = await fill();
    await user.click(createButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the server");
    await waitFor(() => expect(createButton()).toBeEnabled());
  });

  it("editing the field clears its server error", async () => {
    stubApi({ "POST /users": json({ detail: "x" }, 409) });
    renderRegister();
    const user = await fill();
    await user.click(createButton());
    await screen.findByText(/already exists/);
    await user.type(emailInput(), "x");
    expect(screen.queryByText(/already exists/)).not.toBeInTheDocument();
  });
});

it("tells visitors what a new account can do", () => {
  renderRegister();
  expect(screen.getByText(/New accounts start with Visitor access/)).toBeInTheDocument();
});
