import { APP_ICON_VARIANT_ASSET_PATH } from "../infrastructure/config/appIconVariants";
import React from 'react';

interface AppLogoProps {
  className?: string;
}

export const AppLogo: React.FC<AppLogoProps> = ({ className }) => (
  <img src={APP_ICON_VARIANT_ASSET_PATH.original} alt="" className={className} draggable={false} />
);

export default AppLogo;
