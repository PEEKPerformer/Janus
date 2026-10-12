/** W14: alt text for images uploaded inline in the markdown editor. */
import React, { useState } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { MarkdownInput } from "../components/MarkdownInput";

jest.mock("../imagePicker", () => ({
  pickLibraryImage: jest.fn(async () => ({
    kind: "picked",
    file: { uri: "file:///p.jpg", name: "p.jpg", mimeType: "image/jpeg" },
  })),
}));

function Host({
  initial = "",
  onUploadImage,
}: {
  initial?: string;
  onUploadImage?: () => Promise<string>;
}) {
  const [value, setValue] = useState(initial);
  return (
    <MarkdownInput
      value={value}
      onChangeValue={setValue}
      source="lemmy"
      onUploadImage={onUploadImage}
      testID="md"
    />
  );
}

const input = () => screen.getByTestId("md");

describe("MarkdownInput alt text", () => {
  it("offers alt text after an inline upload and writes ![alt](url)", async () => {
    const onUploadImage = jest.fn(async () => "https://img/x.png");
    render(<Host onUploadImage={onUploadImage} />);
    fireEvent.press(screen.getByLabelText("Insert image"));
    await waitFor(() =>
      expect(input().props.value).toContain("![](https://img/x.png)"),
    );
    expect(screen.getByText("Image added")).toBeTruthy();
    fireEvent.press(screen.getByTestId("alt-text-open"));
    fireEvent.changeText(
      await screen.findByTestId("alt-text-input"),
      "A [tiny] cat",
    );
    await act(async () => {
      fireEvent.press(screen.getByTestId("alt-text-save"));
    });
    expect(input().props.value).toBe("![A (tiny) cat](https://img/x.png) ");
    expect(screen.queryByText("Image added")).toBeNull();
  });

  it("the prompt can be dismissed", async () => {
    render(<Host onUploadImage={async () => "https://img/y.png"} />);
    fireEvent.press(screen.getByLabelText("Insert image"));
    await screen.findByText("Image added");
    fireEvent.press(screen.getByLabelText("Dismiss alt text prompt"));
    expect(screen.queryByTestId("alt-text-chip")).toBeNull();
  });

  it("offers to edit the alt text of the image under the caret", async () => {
    const text = "see ![old](https://img/z.png) here";
    render(<Host initial={text} />);
    fireEvent(input(), "focus");
    fireEvent(input(), "selectionChange", {
      nativeEvent: { selection: { start: 8, end: 8 } },
    });
    expect(screen.getByText("Alt: old")).toBeTruthy();
    fireEvent.press(screen.getByText("Edit alt text"));
    const field = await screen.findByTestId("alt-text-input");
    expect(field.props.value).toBe("old");
    fireEvent.changeText(field, "new words");
    await act(async () => {
      fireEvent.press(screen.getByTestId("alt-text-save"));
    });
    expect(input().props.value).toBe(
      "see ![new words](https://img/z.png) here",
    );
  });
});
