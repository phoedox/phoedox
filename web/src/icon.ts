import { svg, type SVGTemplateResult } from "lit";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";
import {
  ArrowLeft, ArrowRight, Bold, Bot, Box, Check, ChevronDown, ChevronUp, Code, Copy, Heading1, Heading2, Heading3, History, Italic, Link2, List, ListOrdered, Quote, Redo2, SquareCode, Undo2, ExternalLink, FilePlus, FileText, FolderOpen, House,
  KeyRound, Link, ListChecks, LogIn, LogOut, Menu, Pin, Play, Search, Star, ShieldCheck, CreditCard, UserPlus, UserRound, Users, Pencil, Plus, Scale, Settings, Trash2, X,
  Cpu, Layers, DoorOpen, Router, RadioTower, Wifi, Network, EthernetPort, Phone, Rows4, Server, Cable, Plug, PlugZap, Lightbulb, Package, Workflow, Database, Monitor, Boxes, Container, Shapes, Tag, CircleDot, Waypoints, Paperclip, Upload, Image, Download, Table, CircleAlert, ChevronRight, Maximize2, Building2, Share2, Lock, LockOpen, UserMinus, Clock, Globe, Archive, RotateCcw, Webhook, Send, Puzzle, Store, BadgeCheck, TriangleAlert, ScrollText, Power, Repeat, LayoutGrid, BatteryCharging, Save, Minus, FileCode, BetweenHorizontalEnd, BetweenVerticalEnd, TableRowsSplit, TableColumnsSplit, FilePen, Minimize2, FolderPlus, Folder, SquareKanban, CalendarDays, Flag, GripVertical, Columns3, ArrowUp, ArrowDown, Languages, Info, MessageSquareWarning, OctagonAlert, User, Heart, Bookmark, CircleCheck, Zap, Flame, Rocket, Shield, Sparkles, Calendar, Timer, Sigma, SquarePlay, GitBranch, Frame, Type, Highlighter, Underline, Strikethrough, Palette, GitCompare, AppWindow, Contrast, WandSparkles, Paintbrush, SunMoon, ListTodo, Heading, TextQuote, Hourglass, Link2Off, SquareTerminal, Gauge, WashingMachine, Crosshair, Wrench, BookOpenCheck, GalleryHorizontal, LayoutDashboard, Sheet, ChartSpline, Vote, Calculator, ListTree, ChartGantt, SquareSplitHorizontal, MapPinned,
  MousePointer2, PenTool, MapPin, Ruler, ImageUp, ZoomIn, ZoomOut, Maximize, LandPlot, GitFork, Church,
  CircleDashed, RefreshCw, Keyboard, Camera, BrickWall, Import, DoorClosed, Rotate3d,
  HardDrive, Mail, ChevronLeft, GitMerge, Terminal, Radar, AlignStartVertical, AlignCenterVertical, AlignEndVertical, AlignStartHorizontal, AlignCenterHorizontal, AlignEndHorizontal, AlignHorizontalSpaceAround, AlignVerticalSpaceAround, Group, Ungroup, Grid3x3, Braces, Activity, Reply, MessageSquare, MessageSquarePlus, Bell, BellOff, BellRing, AtSign, SquareCheckBig, CalendarClock, CircleArrowUp, ShieldAlert, FileArchive, ArrowRightLeft, Loader, PackageOpen, UserX, PanelLeftClose, PanelLeftOpen, Binary, Rows3, HardDriveDownload, MonitorPlay, FileSignature, FileKey, Pause, FlaskConical, Gift, SquarePen, FolderInput, ChevronsDownUp, ChevronsUpDown, GitCommitHorizontal, GitPullRequest, Circle, BotMessageSquare, Handshake, FolderMinus, FolderLock, UserCog,
  Hand, Square, Diamond, MoveUpRight, StickyNote, Wand, Eraser, Video, BookOpen, ImagePlus, Spline, BringToFront, SendToBack, Presentation, Scissors, ClipboardPaste, SquareDashedMousePointer, CopyPlus, CircleMinus, FileDown, Replace, ReplaceAll, TextSearch, Ellipsis, HeartPulse, Percent, Coins, SpellCheck, Eye, EyeOff, Inbox, RotateCw, Bug, CircleHelp, UserCheck, MessageSquareText, Smartphone, Mic, Component, RectangleHorizontal, TextCursorInput, LetterText, SquareCheck, ToggleRight, SlidersHorizontal, PanelTop, PanelBottom, SquareStack, Smile, ChartColumn, CircleUser, Settings2,
 Cctv, BrickWallFire, ServerCog, ShipWheel, Cloud, CloudCog, CircleCheckBig, ChartLine, QrCode, GraduationCap, BrainCircuit, Pipette, GitBranchPlus, CircleX, ImageDown, CircleStop, FileDiff, CornerDownRight, Radio, Crown, Infinity as InfinityIcon, Unlink, Ban, Unplug, Printer, Blend,
} from "lucide";

type Node = [string, Record<string, string | number>][];

// Only imported icons end up in the bundle. Add new ones here.
const icons: Record<string, Node> = {
  ArrowLeft, ArrowRight, Bold, Bot, Box, Check, ChevronDown, ChevronUp, Code, Copy, Heading1, Heading2, Heading3, History, Italic, Link2, List, ListOrdered, Quote, Redo2, SquareCode, Undo2, ExternalLink, FilePlus, FileText, FolderOpen, House,
  KeyRound, Link, ListChecks, LogIn, LogOut, Menu, Pin, Play, Search, Star, ShieldCheck, CreditCard, UserPlus, UserRound, Users, Pencil, Plus, Scale, Settings, Trash2, X,
  Cpu, Layers, DoorOpen, Router, RadioTower, Wifi, Network, EthernetPort, Phone, Rows4, Server, Cable, Plug, PlugZap, Lightbulb, Package, Workflow, Database, Monitor, Boxes, Container, Shapes, Tag, CircleDot, Waypoints, Paperclip, Upload, Image, Download, Table, CircleAlert, ChevronRight, Maximize2, Building2, Share2, Lock, LockOpen, UserMinus, Clock, Globe, Archive, RotateCcw, Webhook, Send, Puzzle, Store, BadgeCheck, TriangleAlert, ScrollText, Power, Repeat, LayoutGrid, BatteryCharging, Save, Minus, FileCode, BetweenHorizontalEnd, BetweenVerticalEnd, TableRowsSplit, TableColumnsSplit, FilePen, Minimize2, FolderPlus, Folder, SquareKanban, CalendarDays, Flag, GripVertical, Columns3, ArrowUp, ArrowDown, Languages, Info, MessageSquareWarning, OctagonAlert, User, Heart, Bookmark, CircleCheck, Zap, Flame, Rocket, Shield, Sparkles, Calendar, Timer, Sigma, SquarePlay, GitBranch, Frame, Type, Highlighter, Underline, Strikethrough, Palette, GitCompare, AppWindow, Contrast, WandSparkles, Paintbrush, SunMoon, ListTodo, Heading, TextQuote, Hourglass, Link2Off, SquareTerminal, Gauge, WashingMachine, Crosshair, Wrench, BookOpenCheck, GalleryHorizontal, LayoutDashboard, Sheet, ChartSpline, Vote, Calculator, ListTree, ChartGantt, SquareSplitHorizontal, MapPinned,
  MousePointer2, PenTool, MapPin, Ruler, ImageUp, ZoomIn, ZoomOut, Maximize, LandPlot, GitFork, Church,
  CircleDashed, RefreshCw, Keyboard, Camera, BrickWall, Import, DoorClosed, Rotate3d,
  HardDrive, Mail, ChevronLeft, GitMerge, Terminal, Radar, AlignStartVertical, AlignCenterVertical, AlignEndVertical, AlignStartHorizontal, AlignCenterHorizontal, AlignEndHorizontal, AlignHorizontalSpaceAround, AlignVerticalSpaceAround, Group, Ungroup, Grid3x3, Braces, Activity, Reply, MessageSquare, MessageSquarePlus, Bell, BellOff, BellRing, AtSign, SquareCheckBig, CalendarClock, CircleArrowUp, ShieldAlert, FileArchive, ArrowRightLeft, Loader, PackageOpen, UserX, PanelLeftClose, PanelLeftOpen, Binary, Rows3, HardDriveDownload, MonitorPlay, FileSignature, FileKey, Pause, FlaskConical, Gift, SquarePen, FolderInput, ChevronsDownUp, ChevronsUpDown, GitCommitHorizontal, GitPullRequest, Circle, BotMessageSquare, Handshake, FolderMinus, FolderLock, UserCog,
  Hand, Square, Diamond, MoveUpRight, StickyNote, Wand, Eraser, Video, BookOpen, ImagePlus, Spline, BringToFront, SendToBack, Presentation, Scissors, ClipboardPaste, SquareDashedMousePointer, CopyPlus, CircleMinus, FileDown, Replace, ReplaceAll, TextSearch, Ellipsis, HeartPulse, Percent, Coins, SpellCheck, Eye, EyeOff, Inbox, RotateCw, Bug, CircleHelp, UserCheck, MessageSquareText, Smartphone, Mic, Component, RectangleHorizontal, TextCursorInput, LetterText, SquareCheck, ToggleRight, SlidersHorizontal, PanelTop, PanelBottom, SquareStack, Smile, ChartColumn, CircleUser, Settings2,
 Cctv, BrickWallFire, ServerCog, ShipWheel, Cloud, CloudCog, CircleCheckBig, ChartLine, QrCode, GraduationCap, BrainCircuit, Pipette, GitBranchPlus, CircleX, ImageDown, CircleStop, FileDiff, CornerDownRight, Radio, Crown, Infinity: InfinityIcon, Unlink, Ban, Unplug, Printer, Blend,
} as unknown as Record<string, Node>;

/** Renders a Lucide icon by its PascalCase name. */
export function icon(name: keyof typeof icons | string, size = 16): SVGTemplateResult {
  // Unknown names (e.g. icons named by plugins) fall back to the puzzle piece.
  const inner = (icons[name] ?? icons.Puzzle).map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(" ")}/>`).join("");
  return svg`<svg class="ico" width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${unsafeSVG(inner)}</svg>`;
}

export const iconNames = Object.keys(icons);

/** PascalCase name of a Lucide name from a manifest ("battery-charging" → "BatteryCharging"). */
export function lucideName(kebab: string): string {
  return kebab.split("-").map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join("");
}

/** The SVG markup of an icon as a string (for Markdown rendering). */
export function iconSVG(name: string, size = 16): string {
  const inner = (icons[name] ?? icons.Puzzle).map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(" ")}/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

/** Icons offered for callouts. */
export const calloutIcons = ["Info", "Lightbulb", "MessageSquareWarning", "TriangleAlert", "OctagonAlert", "CircleCheck", "User", "Users", "Star", "Heart",
  "Bookmark", "Flag", "Pin", "Clock", "Calendar", "Zap", "Flame", "Rocket", "Shield", "Lock", "KeyRound", "Sparkles", "Bot", "Server", "Database", "Code"];
